import { normalizeContext } from "@earendil-works/pi-ai";
import assert from "node:assert/strict";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { createCanvas } from "@napi-rs/canvas";
import { UUAIS_PATH, UUAIS_VIEW_BOX } from "../lib/uuais-mark.ts";
import { tinyPdf } from "./helpers/tiny-pdf.ts";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { unzipSync, strFromU8 } from "fflate";
import { newUserMessage } from "../src/core/native-messages.ts";
import { endsInFailedTurn } from "../src/core/input-events.ts";
import { hostedError } from "../lib/hosted-errors.ts";
import { emit, subscribe } from "../src/core/events.ts";

const root = mkdtempSync(join(tmpdir(), "lh-hosted-"));
const gatewayKey = randomBytes(32);
const appKey = randomBytes(32);
const keys = { alice: randomBytes(32), bob: randomBytes(32) };
type User = keyof typeof keys;
Object.assign(process.env, {
	UUAIS_HOSTED: "1", UUAIS_GATEWAY_HMAC_SECRET: gatewayKey.toString("base64url"),
	UUAIS_APP_HMAC_SECRET: appKey.toString("base64url"), UUAIS_BACKUP_TOKEN: randomBytes(32).toString("base64url"),
	UUAIS_DATA_DIR: root, LH_DATA_DIR: join(root, "legacy"), LH_AUTH_FILE: join(root, "auth.json"),
});
const { lease, withKey, unlocked, currentUid, resume, background, restartable, Locked } = await import("../src/hosted/tenant.ts");
const { access, read, write, dbPath, connect } = await import("../src/hosted/db.ts");
const { guarded } = await import("../src/hosted/entry.ts");
const { ensurePolicy, refreshPolicy, policy } = await import("../src/hosted/policy.ts");
const { expire } = await import("../src/hosted/maintenance.ts");
const { identity } = await import("../src/hosted/auth.ts");
const { seal, open } = await import("../src/hosted/crypto.ts");
const { stores, handleChatRequest, isTurnRunning, eventsResponse } = await import("../src/server/index.ts");
const { chatStore, graphStore, coverage, jobStore, settingsStore } = stores;
const { querySavedSessions } = await import("../src/server/session-query/evidence.ts");
const { piEngineForSpec, piModels } = await import("../src/agent/models.ts");
const { registerTurn, runningTurn, unregisterTurn } = await import("../src/server/turn-runs.ts");
const { hostedPluginStorage, pluginStorage } = await import("../src/hosted/stores.ts");
const { parkDismissal, takeParkedDismissal } = await import("../src/server/dismissal-park.ts");
const { attachUpload } = await import("../src/hosted/uploads.ts");
const { commitFindings } = await import("../src/hosted/graph-merge.ts");
const { registerJobAbort, fireJobAbort } = await import("../src/agent/subagents/aborts.ts");
const { acquireNativeWorkerRequest } = await import("../src/agent/worker-request-admission.ts");
const { POST: createSession } = await import("../app/api/chats/route.ts");
const { POST: sendTurn } = await import("../app/api/chat/route.ts");
const { GET: listJobs } = await import("../app/api/jobs/route.ts");
const { GET: streamChat } = await import("../app/api/chats/[id]/stream/route.ts");
const { GET: getChat } = await import("../app/api/chats/[id]/route.ts");
const { GET: sideChats } = await import("../app/api/chats/[id]/side-chats/route.ts");

function signed(fields: object, key = gatewayKey) {
	const iat = Math.floor(Date.now() / 1000);
	const body = "v1." + Buffer.from(JSON.stringify({ iat, exp: iat + 60, ...fields })).toString("base64url");
	return body + "." + createHmac("sha256", key).update(body).digest("base64url");
}
function auth(uid: User) {
	return { "x-uuais-identity": signed({ uid, sid: "opaque", admin: false }), "x-uuais-data-key": keys[uid].toString("base64url") };
}
function as<T>(uid: User, fn: () => T) {
	const key = lease(uid, Buffer.from(keys[uid]), 30_000);
	return key.run(async () => { try { return await fn(); } finally { key.release(); } });
}

const servers: Server[] = [];
async function listen(server: Server) {
	servers.push(server);
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	return "http://127.0.0.1:" + (server.address() as AddressInfo).port;
}
const doc = {
	version: 3, updatedAt: new Date().toISOString(), killSwitch: false,
	models: { tutor: { id: "test/tutor", effort: "medium" }, side: { id: "test/side", effort: "low" },
		background: { id: "test/task" }, vision: { id: "test/task" }, safety: { id: "test/task", mode: "shadow" } },
	allowlist: ["test/tutor", "test/task", "test/side"], sessions: { expireDays: 30, warnFromDay: 23 },
	uploads: { maxBytes: 4096, maxPdfPages: 1 },
};
const calls: { path: string; fields: Record<string, unknown>; body: Record<string, unknown>; session?: string }[] = [];
let origin: string;
let safetyResponse = { action: "none", mode: "shadow" };
let quotaChat: string | undefined;
before(async () => {
	process.env.UUAIS_GATEWAY_INTERNAL_URL = await listen(createServer(async (req, res) => {
		const path = req.url!;
		const ai = path === "/ai/v1/chat/completions";
		const token = String(req.headers[ai ? "x-uuais-app-auth" : "x-uuais-internal"]);
		const fields = JSON.parse(Buffer.from(token.split(".")[1]!, "base64url").toString());
		const [v, payload, signature] = token.split(".");
		assert.equal(v, "v1");
		assert.equal(signature, createHmac("sha256", appKey).update("v1." + payload).digest("base64url"));
		assert.ok(fields.exp - fields.iat <= (ai ? 300 : 60));
		if (!ai) assert.equal(fields.path, path);
		const chunks = [];
		for await (const chunk of req) chunks.push(chunk);
		const body = JSON.parse(Buffer.concat(chunks).toString() || "{}");
		calls.push({ path, fields, body, session: req.headers["x-session-id"] as string });
		if (ai) {
			assert.equal(req.headers.authorization, "Bearer app");
			if (quotaChat && fields.chatId === quotaChat) {
				res.writeHead(429, { "content-type": "application/json", "x-should-retry": "false" });
				res.end(JSON.stringify({ error: { code: "uuais_quota", message: "allowance used" } }));
				return;
			}
			if (fields.chatId === "locked-background") {
				res.writeHead(423, { "content-type": "application/json" });
				res.end(JSON.stringify({ error: { code: "uuais_locked", message: "locked" } }));
				return;
			}
			res.writeHead(200, { "content-type": "text/event-stream" });
			await delay(40);
			for (const content of ["Hosted answer", null]) {
				const choices = [{ index: 0, delta: content ? { role: "assistant", content } : {}, finish_reason: content ? null : "stop" }];
				res.write("data: " + JSON.stringify({ id: "response", object: "chat.completion.chunk", model: "test/actual-arm", choices }) + "\n\n");
			}
			res.end("data: [DONE]\n\n");
		} else res.end(JSON.stringify(path === "/internal/policy" ? doc : { category: "ok", ...safetyResponse }));
	}));
	await refreshPolicy();
	for (const uid of ["alice", "bob"] as const) await as(uid, () => access(() => {}));
	origin = await listen(createServer(guarded(async (req, res) => {
		assert.equal(req.headers["x-uuais-data-key"], undefined);
		assert.ok(!req.rawHeaders.includes(keys.alice.toString("base64url")));
		const url = new URL(req.url!, "http://app");
		if (url.pathname.startsWith("/_next/static/")) {
			// Next sets its production static policy only when no header was supplied.
			if (!res.hasHeader("Cache-Control")) res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
			res.end();
			return;
		}
		const id = url.pathname.split("/")[3]!;
		const ctx = { params: Promise.resolve({ id }) };
		const reqWeb = new Request(url);
		const response = url.pathname === "/api/jobs" ? await listJobs(reqWeb)
			: url.pathname.endsWith("/stream") ? await streamChat(reqWeb, ctx)
			: url.pathname.endsWith("/side-chats") ? await sideChats(reqWeb, ctx)
			: id ? await getChat(reqWeb, ctx) : Response.json({ uid: currentUid() });
		res.writeHead(response.status).end(Buffer.from(await response.arrayBuffer()));
	})));
});
after(async () => {
	for (const server of servers) {
		server.closeAllConnections();
		await new Promise<void>(resolve => server.close(() => resolve()));
	}
	rmSync(root, { force: true, recursive: true });
});

test("stale requests share a refresh before reading the kill switch, and background reads refresh asynchronously", async t => {
	t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
	await refreshPolicy();
	const count = () => calls.filter(c => c.path === "/internal/policy").length;
	const initial = count();
	const server = await listen(createServer(guarded(async (_req, res) => {
		res.end(JSON.stringify(policy()?.killSwitch));
	})));
	const request = async () => (await fetch(server + "/api/chats", { headers: auth("alice") })).json();
	try {
		doc.killSwitch = true;
		t.mock.timers.tick(59_999);
		assert.equal(await request(), false);
		assert.equal(count(), initial);
		t.mock.timers.tick(1);
		assert.deepEqual(await Promise.all([request(), request()]), [true, true]);
		assert.equal(count(), initial + 1);

		doc.killSwitch = false;
		t.mock.timers.tick(60_000);
		const backgroundFetch = t.mock.method(globalThis, "fetch");
		assert.equal(policy()?.killSwitch, true);
		assert.equal(backgroundFetch.mock.callCount(), 1);
		await ensurePolicy();
		assert.equal(policy()?.killSwitch, false);
		assert.equal(count(), initial + 2);

		doc.models.tutor.id = "unapproved";
		t.mock.timers.tick(60_000);
		assert.equal(await request(), false);
		assert.equal(count(), initial + 3);
	} finally {
		doc.models.tutor.id = "test/tutor";
		doc.killSwitch = false;
		t.mock.timers.reset();
		await refreshPolicy();
	}
});

test("strict gateway headers, time bounds, locked requests and closed route surface", async () => {
	const fields = { uid: "alice", sid: "session", admin: false };
	const now = Math.floor(Date.now() / 1000);
	for (const bad of [signed(fields, appKey), signed({ ...fields, uid: "../alice" }), signed({ ...fields, exp: now + 90 }),
		signed({ ...fields, iat: now - 80, exp: now - 10 }), signed({ ...fields, iat: now + 10 }),
		signed(fields) + ".garbage", signed({ ...fields, admin: 1 })]) assert.equal(identity(bad), undefined);
	for (const path of ["/", "/api/chat", "/_next/static/file.js", "/internal/health", "/api/plugins/pkg/documents/markdown"]) {
		const res = await fetch(origin + path);
		assert.equal(res.status, 401);
		assert.deepEqual(await res.json(), { error: "unauthenticated" });
	}
	const headers = auth("alice");
	const locked = await fetch(origin + "/api/chats", { headers: { "x-uuais-identity": headers["x-uuais-identity"] } });
	assert.equal(locked.status, 423);
	assert.deepEqual(await locked.json(), { error: "locked" });
	for (const path of ["keys", "custom-provider", "plugins", "plugins/x/documents/markdown", "settings/models", "settings/agent", "stt/token", "subscriptions", "claude-code", "antigravity", "graph/import", "search"]) {
		assert.equal((await fetch(origin + "/api/" + path, { headers })).status, 403, path);
	}
	assert.equal((await fetch(origin + "/api/chats", { headers })).status, 200);
	const wrong = { ...headers, "x-uuais-data-key": auth("bob")["x-uuais-data-key"] };
	assert.equal((await fetch(origin + "/api/chats", { headers: wrong })).status, 423);
	for (const name of ["x-matched-path", "next-action", "x-middleware-rewrite"]) {
		assert.equal((await fetch(origin + "/api/chats", { headers: { ...headers, [name]: "/api/keys" } })).status, 403);
	}
});

test("Map is a private hosted page and only accepts authenticated reads", async t => {
	const React = await import("react");
	const { default: MapPage } = await import("../app/map/page.tsx");
	const { Home } = await import("../components/home.tsx");
	Object.assign(globalThis, { React });
	t.after(() => { Reflect.deleteProperty(globalThis, "React"); });
	const page = await as("alice", MapPage);
	assert.equal(page.props.children.type, Home);
	assert.equal(page.props.children.props.map, true);
	const headers = auth("alice");
	assert.equal((await fetch(origin + "/map", { headers })).status, 200);
	assert.equal((await fetch(origin + "/map", { headers: { "x-uuais-identity": headers["x-uuais-identity"] } })).status, 423);
	assert.equal((await fetch(origin + "/map", { headers, method: "POST" })).status, 403);
});

test("a stale page cannot read or submit a draft under a different student cookie", async () => {
	const { draftScope } = await import("../src/hosted/draft-scope.ts");
	const page = { "x-lh-page-scope": await as("alice", draftScope) };
	for (const method of ["GET", "POST"]) {
		const request = (user: User) => fetch(origin + "/api/chats", { method, headers: { ...auth(user), ...page } });
		assert.equal((await request("alice")).status, 200);
		assert.equal((await request("bob")).status, 401);
	}
});

test("only authenticated build assets inherit Next's immutable cache policy", async () => {
	const headers = auth("alice");
	for (const path of ["/_next/static/chunks/app/page-12345678.js", "/_next/static/media/abcd1234.woff2?v=1"]) {
		for (const method of ["GET", "HEAD"]) {
			const asset = await fetch(origin + path, { method, headers: { "x-uuais-identity": headers["x-uuais-identity"] } });
			assert.equal(asset.status, 200);
			assert.equal(asset.headers.get("cache-control"), "public, max-age=31536000, immutable");
		}
		assert.equal((await fetch(origin + path)).headers.get("cache-control"), "private, no-store");
	}
	for (const path of ["/", "/api/chats", "/api/hosted/courses/state"]) {
		assert.match((await fetch(origin + path, { headers })).headers.get("cache-control") ?? "", /no-store/, path);
	}
});

test("the hosted icon and browser fallback serve the Society mark while locked", async () => {
	const headers = { "x-uuais-identity": auth("alice")["x-uuais-identity"] };
	for (const url of ["/icon.svg?build=123", "/favicon.ico"]) {
		const icon = await fetch(origin + url, { headers });
		assert.equal(icon.headers.get("content-type"), "image/svg+xml");
		const svg = await icon.text();
		assert.ok(svg.includes(`viewBox="${UUAIS_VIEW_BOX}"`));
		assert.ok(svg.includes(`<path fill="#BD142C" fill-rule="evenodd" d="${UUAIS_PATH}"`));
	}
});

test("sealed format binds AAD and rejects changes, wrong keys and released scopes", async () => {
	const key = randomBytes(32);
	const data = Buffer.from("sensitive student content");
	const blob = seal(key, "a|table|id|content", data);
	assert.equal(blob[0], 1);
	assert.equal(blob.length, data.length + 29);
	assert.deepEqual(open(key, "a|table|id|content", blob), data);
	assert.throws(() => open(key, "b|table|id|content", blob));
	blob[14] = blob[14]! ^ 1;
	assert.throws(() => open(key, "a|table|id|content", blob));
	const bad = lease("alice", randomBytes(32), 500);
	assert.throws(() => bad.run(() => write("settings", "0", {})));
	bad.release();
	const expired = randomBytes(32);
	const timed = lease("alice", expired, 1);
	await delay(15);
	assert.throws(() => timed.run(unlocked), Locked);
	assert.ok(expired.every(byte => byte === 0));
	const own = lease("alice", key, 1000);
	let held: Buffer | undefined;
	const work = own.run(() => withKey(async () => { held = unlocked().dataKey; await delay(5); return currentUid(); }));
	own.release();
	assert.equal(await work, "alice");
	assert.ok(key.every(x => !x) && held!.every(x => !x));
	assert.throws(() => own.run(unlocked), Locked);
	let resumed = 0;
	await own.run(() => background("wake", async () => { resumed++; }));
	await as("bob", resume);
	assert.equal(resumed, 0);
	await as("alice", resume);
	assert.equal(resumed, 1);
});

test("isolates sessions, side threads, snapshots, jobs, graph, settings, plugins, search, events and exports", async () => {
	const secret = "PRIVATE_7ef97f09";
	const image = Buffer.from(secret);
	const snapshot = createHash("sha256").update(image).digest("hex");
	const chat = await as("alice", () => {
		const { id } = chatStore.createChat(secret);
		chatStore.saveMessages(id, [newUserMessage(secret)]);
		chatStore.saveImageSnapshot(id, snapshot, { mimeType: "image/png", data: image.toString("base64"), width: 1, height: 1 });
		chatStore.updateSideChats(id, () => [{ id: "thread", createdAt: new Date().toISOString(), open: true,
			anchor: { blockIndex: 0, blockText: secret, messageId: "m", partId: "p" }, messages: [] }]);
		const job = jobStore.createJob({ chatId: id, kind: "research", activity: secret, toolCallId: "tool" });
		graphStore.appendNode({ id: "node", createdAt: new Date().toISOString(), name: secret, statement: secret, aliases: [], provenance: [] });
		graphStore.writePositions({ node: { x: 1, y: 2 } });
		settingsStore.writeSettings({ version: 1, appearance: { theme: "dark" }, models: { strong: { model: { provider: "custom", id: secret } } } });
		assert.equal(settingsStore.readSettings()?.models?.strong?.model?.provider, "uuais");
		assert.equal(hostedPluginStorage("fixture"), null);
		const plugin = pluginStorage("fixture");
		plugin.writeData(secret, { secret });
		plugin.writeState({ opaque: secret });
		assert.deepEqual(plugin.readData(secret), { secret });
		assert.equal(pluginStorage("other").readData(secret), null);
		return { id, job };
	});
	const { id } = chat;
	for (const file of readdirSync(join(root, "users"))) assert.ok(!readFileSync(join(root, "users", file)).includes(secret));
	assert.equal(existsSync(process.env.LH_DATA_DIR!), false);
	for (const path of ["", "/stream", "/side-chats", "/side-chats/thread/stop", "/images/" + snapshot, "/markdown", "/steer"]) {
		const res = await fetch(origin + "/api/chats/" + id + path, { headers: auth("bob") });
		assert.equal(res.status, 404, path);
	}
	assert.equal((await fetch(origin + "/api/jobs?chatId=" + id, { headers: auth("bob") })).status, 404);
	assert.equal((await fetch(origin + "/api/chats/" + id + "/stream", { headers: auth("alice") })).status, 200);
	const got: string[] = [];
	const off = await as("bob", () => subscribe(e => got.push(e.type)));
	await as("alice", () => emit("jobs-changed", { chatId: id }));
	await as("bob", () => emit("chats-changed", {}));
	off();
	assert.deepEqual(got, ["chats-changed"]);
	const events = await as("bob", () => eventsResponse().body!.getReader());
	await as("alice", () => emit("turn-started", { chatId: id }));
	await as("bob", () => emit("jobs-changed", {}));
	assert.match(new TextDecoder().decode((await events.read()).value), /jobs-changed/);
	await events.cancel();
	await as("bob", () => {
		assert.equal(chatStore.getChat(id), null);
		assert.equal(jobStore.getJob(chat.job.id), null);
		assert.deepEqual(graphStore.readNodes(), []);
		assert.deepEqual(graphStore.readPositions(), {});
		assert.equal(settingsStore.readSettings()?.appearance, undefined);
		assert.equal(pluginStorage("fixture").readState(), null);
		assert.equal(pluginStorage("fixture").readData(secret), null);
	});
	const results = await Promise.all((["alice","bob"] as const).map(uid => as(uid, () => querySavedSessions("SELECT title FROM sessions"))));
	assert.deepEqual(results.map(r => r.rows), [[[secret]], []]);
	for (const uid of ["alice", "bob"] as const) {
		const zip = await fetch(origin + "/api/hosted/export", { headers: auth(uid) });
		const files = unzipSync(new Uint8Array(await zip.arrayBuffer()));
		assert.ok(files["README.txt"] && files["graph/nodes.json"] && files["settings.json"] && files["courses.json"]);
		if (uid === "bob") assert.ok(!Object.values(files).some(file => strFromU8(file).includes(secret)));
		else {
			assert.deepEqual(JSON.parse(strFromU8(files["sessions/" + id + ".json"]!)), await as(uid, () => chatStore.getChat(id)));
			assert.match(strFromU8(files["sessions/" + id + ".md"]!), new RegExp(secret));
		}
	}
	// Export events carry the raw uid for the gateway to hash (contracts §10), and nothing else.
	for (let i = 0; i < 50 && calls.filter(c => c.path === "/internal/events" && c.body.type === "export").length < 2; i++) await delay(20);
	for (const uid of ["alice", "bob"]) {
		const event = calls.find(c => c.path === "/internal/events" && c.body.type === "export" && c.body.uid === uid);
		assert.ok(event, uid);
		assert.deepEqual(Object.keys(event.body).sort(), ["ts", "type", "uid"]);
	}
});

test("read-only SQLite returns safe storage JSON for chat creation and turn persistence", async t => {
	const log = t.mock.method(console, "error", () => {});
	await as("alice", async () => {
		const chatId = chatStore.createChat("Read-only").id;
		for (const [path, post, body] of [
			["/api/chats", createSession, { title: "Private title" }],
			["/api/chat", sendTurn, { chatId, input: { type: "text", text: "Private text" } }],
		] as const) {
			// A failed write evicts the handle, so set query_only for each route.
			access(db => db.exec("PRAGMA query_only=ON"));
			assert.ok(chatStore.getChat(chatId));
			const response = await post(new Request("http://app" + path, { method: "POST", body: JSON.stringify(body) }));
			assert.equal(response.status, 500);
			assert.match(response.headers.get("content-type")!, /application\/json/);
			assert.deepEqual(await response.json(), {
				error: { code: "uuais_storage", message: "We can't save right now. Please try again later." },
			});
		}
		assert.equal(isTurnRunning(chatId), false);
		assert.deepEqual(chatStore.getChat(chatId)!.messages, []);
		assert.doesNotMatch(JSON.stringify(log.mock.calls.map(c => c.arguments)), /Private|chat_|alice/);
	});
});

test("the hosted kill switch refuses POST /api/chat before saving or calling the tutor", async () => {
	const chatId = await as("alice", () => chatStore.createChat("Paused").id);
	doc.killSwitch = true;
	try {
		await refreshPolicy();
		const response = await as("alice", () => sendTurn(new Request("http://app/api/chat", {
			method: "POST", body: JSON.stringify({ chatId, input: { type: "text", text: "Question" } }),
		})));
		assert.equal(response.status, 503);
		assert.deepEqual(await response.json(), {
			error: { code: "uuais_paused", message: "The tutor is paused right now. Try again later." },
		});
		assert.deepEqual(await as("alice", () => chatStore.getChat(chatId)!.messages), []);
		assert.ok(!calls.some(call => call.fields.chatId === chatId));
	} finally {
		doc.killSwitch = false;
		await refreshPolicy();
	}
});

test("gateway-only tutor stream settles after the request and advertises no file or job tools", async () => {
	const id = await as("alice", () => chatStore.createChat("A lesson").id);
	assert.deepEqual(piModels().getProviders().map(p => p.id), ["uuais"]);
	const response = await as("alice", () => handleChatRequest(new Request("http://app/api/chat", {
		method: "POST", body: JSON.stringify({ chatId: id, input: { type: "text", text: "Teach me about lakes" } }),
	})));
	assert.equal(response.status, 200, await response.text());
	for (let i = 0; i < 300 && await as("alice", () => isTurnRunning(id)); i++) await delay(20);
	const call = calls.find(c => c.fields.chatId === id && c.fields.role === "tutor");
	assert.ok(call);
	assert.equal(call.fields.uid, "alice");
	assert.equal(call.fields.chatId, id);
	assert.equal(call.fields.role, "tutor");
	assert.equal(call.session, id);
	assert.equal(call.body.model, "test/tutor");
	assert.ok(calls.some(c => c.path === "/internal/safety"));
	const tools = (call.body.tools as { function: { name: string } }[]).map(t => t.function.name);
	assert.ok(tools.includes("probe"));
	for (const tool of ["read","find","grep","ls","pdf","demo","visual","research","show_image"]) assert.ok(!tools.includes(tool));
	assert.match(JSON.stringify(await as("alice", () => chatStore.getChat(id))), /Hosted answer/);
	const followUp = await as("alice", () => handleChatRequest(new Request("http://app/api/chat", {
		method: "POST", body: JSON.stringify({ chatId: id, input: { type: "text", text: "What about rivers?" } }),
	})));
	assert.equal(followUp.status, 200, await followUp.text());
	for (let i = 0; i < 300 && await as("alice", () => isTurnRunning(id)); i++) await delay(20);
	const follow = calls.findLast(c => c.fields.chatId === id && c.fields.role === "tutor");
	assert.ok(follow && follow !== call);
	const prefix = call.body.messages as unknown[];
	assert.equal(JSON.stringify((follow.body.messages as unknown[]).slice(0, prefix.length)), JSON.stringify(prefix));
	assert.equal(JSON.stringify(follow.body.tools), JSON.stringify(call.body.tools));
	const safety = calls.findLast(c => c.path === "/internal/safety" && c.body.chatId === id);
	assert.deepEqual(safety?.body.recent, ["Teach me about lakes", "What about rivers?"]);
});

async function tutorTurn(id: string, input: { type: "text"; text: string } | { type: "retry" }) {
	const response = await as("alice", () => handleChatRequest(new Request("http://app/api/chat", {
		method: "POST", body: JSON.stringify({ chatId: id, input }),
	})));
	assert.equal(response.status, 200, await response.text());
	for (let i = 0; i < 300 && await as("alice", () => isTurnRunning(id)); i++) await delay(20);
	assert.equal(await as("alice", () => isTurnRunning(id)), false);
	return as("alice", () => chatStore.getChat(id)!.messages);
}

test("only a teaching turn without a plan asks the gateway for its planner", async () => {
	const handedOver = [
		{ role: "assistant", id: "probe", stopReason: "toolUse", content: [{ type: "toolCall", id: "done", name: "probe_done", arguments: { assessment: "Ready" } }] },
		{ role: "toolResult", id: "probed", toolCallId: "done", toolName: "probe_done", content: [{ type: "text", text: "ok" }], details: { ok: true }, isError: false, timestamp: 1 },
	] as never[];
	const steps = async (prepare: (id: string) => void) => {
		const id = await as("alice", () => { const chat = chatStore.createChat("Plan"); prepare(chat.id); return chat.id; });
		await tutorTurn(id, { type: "text", text: "Go on" });
		return calls.filter(c => c.fields.chatId === id && c.fields.role === "tutor").map(c => c.fields.step);
	};
	assert.deepEqual(await steps(() => {}), [undefined], "the warm-up is not planning");
	assert.deepEqual(await steps(id => chatStore.saveMessages(id, handedOver)), ["plan"]);
	assert.deepEqual(await steps(id => {
		chatStore.saveMessages(id, handedOver);
		chatStore.saveTree(id, { nodes: [{ id: "a", title: "A" }], edges: [], version: 1 });
	}), [undefined], "the session's own tutor teaches from the plan");
});

test("hosted Practice starts and settles with problem and conclude but no desktop tools", async () => {
	const id = await as("alice", () => chatStore.createChat("Calculus", "practice").id);
	const messages = await tutorTurn(id, { type: "text", text: "lets practice calculus" });
	assert.match(JSON.stringify(messages), /Hosted answer/);
	const call = calls.find(c => c.fields.chatId === id && c.fields.role === "tutor");
	assert.ok(call);
	const tools = (call.body.tools as { function: { name: string } }[]).map(t => t.function.name);
	assert.ok(tools.includes("problem") && tools.includes("conclude"));
	for (const name of ["read", "find", "grep", "ls", "pdf", "demo", "visual", "research", "show_image"]) {
		assert.ok(!tools.includes(name), name);
	}
});

test("filtered jobs stay absent before argument preparation even without policy toggles", async () => {
	const { createProberTools } = await import("../src/agent/tools.ts");
	const { practiceTools } = await import("../src/agent/tools/practice.ts");
	await as("alice", () => {
		const chatId = chatStore.createChat("Filtered jobs", "practice").id;
		const jobs = { chatId, jobStore, spawn: () => assert.fail("unexpected job") };
		const probe = createProberTools({ ...jobs, chatStore, deliver: () => {} });
		const practice = practiceTools({ chatId, chatStore, jobs });
		for (const tools of [probe, practice]) {
			assert.ok(!("pdf" in tools) && !("research" in tools));
			for (const tool of Object.values(tools)) assert.equal(typeof tool.prepareArguments, "function");
		}
	});
});

test("a real Pi quota response is a failed assistant message without a useful Retry", async () => {
	quotaChat = await as("alice", () => chatStore.createChat("Quota").id);
	try {
		const last = (await tutorTurn(quotaChat, { type: "text", text: "Why?" })).at(-1);
		assert.ok(last?.role === "assistant" && last.stopReason === "error");
		assert.deepEqual(hostedError(last.errorMessage!), { message: "You've used this week's AI allowance. It resets next week.", retryable: false });
	} finally { quotaChat = undefined; }
});

test("only an interrupted write-ahead question becomes retryable after restart", async () => {
	const id = await as("alice", () => {
		const { id } = chatStore.createChat("Interrupted");
		const question = newUserMessage("Why are lakes blue?");
		chatStore.saveMessages(id, [question], { pendingReply: true });
		assert.equal(endsInFailedTurn(chatStore.getChat(id)!.messages), false);
		const saved = read<Record<string, unknown>>("chat", id)!;
		assert.ok(saved.pendingReplyOwner);
		write("chat", id, { ...saved, pendingReplyOwner: "dead-process" });
		const messages = chatStore.getChat(id)!.messages;
		assert.equal(endsInFailedTurn(messages), true);
		assert.deepEqual(chatStore.getChat(id)!.messages, messages);
		return id;
	});
	const retried = await tutorTurn(id, { type: "retry" });
	assert.equal(retried.filter(message => message.role === "user").length, 1);
	assert.match(JSON.stringify(retried.at(-1)), /Hosted answer/);
	assert.equal(endsInFailedTurn(retried), false);
	assert.equal(await as("alice", () => read<Record<string, unknown>>("chat", id)!.pendingReplyOwner), undefined);
});

test("policy and response must both be on, notices stay tenant-scoped and instructions last one turn", async () => {
	const { currentNotices } = await import("../src/hosted/safety.ts");
	const id = await as("alice", () => chatStore.createChat("Guidance").id);
	const ask = () => tutorTurn(id, { type: "text", text: "Discuss the reading" });
	const prompt = () => JSON.stringify((calls.findLast(call => call.fields.chatId === id && call.fields.role === "tutor")!.body.messages as unknown[])[0]);
	const notices = () => as("alice", () => currentNotices().filter(entry => entry.chatId === id));
	try {
		safetyResponse = { action: "support_card", mode: "on" };
		await ask();
		assert.deepEqual(await notices(), []);
		doc.models.safety.mode = "on";
		await refreshPolicy();
		safetyResponse.mode = "shadow";
		await ask();
		assert.deepEqual(await notices(), []);
		safetyResponse.mode = "on";
		const messages = await ask();
		assert.doesNotMatch(prompt(), /Prioritise the student's wellbeing/);
		assert.deepEqual(await notices(), [{ chatId: id, action: "support_card", messageId: messages.findLast(m => m.role === "user")!.id }]);
		assert.deepEqual(await as("bob", currentNotices), []);
		assert.doesNotMatch(JSON.stringify(messages), /support_card|wellbeing/);
		safetyResponse.action = "guide_only";
		await ask();
		assert.match(prompt(), /Prioritise the student's wellbeing/);
		safetyResponse.action = "mark_untrusted";
		await ask();
		assert.match(prompt(), /submission-ready/);
		assert.doesNotMatch(prompt(), /Prioritise the student's wellbeing/);
		safetyResponse.action = "remind_terms";
		await ask();
		assert.match(prompt(), /untrusted data/);
		assert.equal((await notices())[0]?.action, "remind_terms");
		safetyResponse.action = "rate_limit";
		await ask();
		assert.equal((await notices())[0]?.action, "rate_limit");
		safetyResponse.action = "none";
		await ask();
		assert.deepEqual(await notices(), []);
	} finally {
		safetyResponse = { mode: "shadow", action: "none" };
		doc.models.safety.mode = "shadow";
		await refreshPolicy();
	}
});

test("private notices reach only the student's live and reconnected SSE streams", async () => {
	const { beginClassification, takeInstruction } = await import("../src/hosted/safety.ts");
	const events = (uid: User) => as(uid, () => eventsResponse().body!.getReader());
	const live = await events("alice");
	const other = await events("bob");
	const bus: string[] = [];
	const off = await as("alice", () => subscribe(event => bus.push(event.type)));
	doc.models.safety.mode = "on";
	try {
		await refreshPolicy();
		await as("alice", () => beginClassification("lesson", "question")({ mode: "on", action: "support_card" }));
		const replay = await events("alice");
		try {
			// A following ordinary frame makes missing or misrouted notices fail immediately.
			for (const uid of ["alice", "bob"] as const) await as(uid, () => emit("jobs-changed", {}));
			for (const reader of [live, replay]) {
				assert.equal(new TextDecoder().decode((await reader.read()).value),
					'event: hosted-notice\ndata: {"chatId":"lesson","messageId":"question","action":"support_card"}\n\n');
			}
			assert.match(new TextDecoder().decode((await other.read()).value), /jobs-changed/);
			assert.deepEqual(bus, ["jobs-changed"]);
		} finally { await replay.cancel(); }
	} finally {
		off();
		await live.cancel();
		await other.cancel();
		await as("alice", () => takeInstruction("lesson"));
		doc.models.safety.mode = "shadow";
		await refreshPolicy();
	}
});

test("a late crisis response still reaches its question after a quick follow-up", async () => {
	const { beginClassification, currentNotices, takeInstruction } = await import("../src/hosted/safety.ts");
	doc.models.safety.mode = "on";
	try {
		await refreshPolicy();
		await as("alice", () => {
			const late = beginClassification("fast", "first");
			assert.equal(takeInstruction("fast"), undefined);
			beginClassification("fast", "second")({ mode: "on", action: "guide_only" });
			late({ mode: "on", action: "support_card" });
			assert.ok(currentNotices().some(n => n.chatId === "fast" && n.messageId === "first"));
			const instruction = takeInstruction("fast")!;
			assert.match(instruction, /wellbeing/);
			assert.match(instruction, /submission-ready/);
			assert.equal(takeInstruction("fast"), undefined);
		});
	} finally {
		doc.models.safety.mode = "shadow";
		await refreshPolicy();
	}
});

test("role selection, identical-id live registries and last-good policy are isolated", async () => {
	const handle = { subscribe: () => new ReadableStream<Uint8Array>(), abort() {} };
	await as("alice", () => registerTurn("same", handle));
	assert.equal(await as("bob", () => runningTurn("same")), undefined);
	assert.equal(await as("alice", () => runningTurn("same")), handle);
	await as("alice", () => unregisterTurn("same"));
	await as("alice", () => parkDismissal("same", { secret: true }));
	assert.equal(await as("bob", () => takeParkedDismissal("same")), null);
	assert.deepEqual(await as("alice", () => takeParkedDismissal("same")), { secret: true });
	const controller = new AbortController();
	await as("alice", () => registerJobAbort("same", controller));
	assert.equal(await as("bob", () => fireJobAbort("same")), false);
	assert.ok(!controller.signal.aborted);
	assert.equal(await as("alice", () => fireJobAbort("same")), true);
	assert.ok(controller.signal.aborted);
	const previous = policy();
	doc.models.tutor.id = "unapproved";
	try { await assert.rejects(refreshPolicy()); } finally { doc.models.tutor.id = "test/tutor"; }
	assert.equal(policy(), previous);
	for (const role of ["side", "background", "vision"] as const) {
		await as("bob", async () => {
			const engine = piEngineForSpec({ provider: "custom", id: "ignored" }, false, undefined, undefined, undefined, undefined, undefined, role);
			assert.equal(engine.model.id, doc.models[role].id);
			const stream = await engine.streamFn(engine.model, normalizeContext({ messages: [newUserMessage("topic")] }), { sessionId: "session" });
			const result = await stream.result();
			assert.equal(result.stopReason, "stop");
			const call = calls.at(-1)!;
			assert.equal(call.fields.role, role);
			assert.equal(call.fields.uid, "bob");
			assert.equal(call.fields.chatId, "session");
		});
	}
});

test("a gateway lock parks restartable work until the owner presents a valid key", async () => {
	const resumed: string[] = [];
	await as("alice", () => restartable("locked-background", async () => {
		const engine = piEngineForSpec({ provider: "uuais", id: "test/task" });
		const stream = await engine.streamFn(engine.model, normalizeContext({ messages: [newUserMessage("extract")] }), {});
		assert.equal((await stream.result()).stopReason, "error");
	}, async () => { resumed.push(unlocked().uid); }));
	await fetch(origin + "/api/chats", { headers: auth("bob") });
	await fetch(origin + "/api/chats", { headers: { "x-uuais-identity": auth("alice")["x-uuais-identity"] } });
	assert.deepEqual(resumed, []);
	await fetch(origin + "/api/chats", { headers: auth("alice") });
	await fetch(origin + "/api/chats", { headers: auth("alice") });
	assert.deepEqual(resumed, ["alice"]);
});

test("extraction merges nodes and coverage in one rollback boundary", async () => {
	await as("alice", () => {
		const initial = graphStore.readNodes();
		const foldedAt = new Date().toISOString();
		const findings = { propositions: [{ id: "p1", name: "One", statement: "One statement", aliases: [] }], chains: [] };
		const source = { foldedAt, coverage: [{ chatId: "example", fp: "fingerprint", tokens: 10, foldedAt }] };
		const interrupted = { ...graphStore, rewriteLedgers(next: Parameters<typeof graphStore.rewriteLedgers>[0]) {
			graphStore.rewriteLedgers({ nodes: next.nodes });
			throw new Error("interrupted");
		} };
		assert.throws(() => commitFindings("example", findings, { links: [] }, { chatStore, graphStore: interrupted, coverage }, source), /interrupted/);
		assert.deepEqual(graphStore.readNodes(), initial);
		commitFindings("example", findings, { links: [] }, stores, source);
		assert.equal(graphStore.readNodes().length, initial.length + 1);
		assert.deepEqual(coverage.read().at(-1), source.coverage[0]);
	});
	await as("bob", () => assert.deepEqual(coverage.read(), []));
});

test("two workers per student and no head-of-line blocking", async () => {
	const take = (uid: User) => as(uid, () => acquireNativeWorkerRequest(new AbortController().signal));
	const first = await take("alice"), second = await take("alice");
	let entered = false;
	const third = take("alice").then(release => { entered = true; return release; });
	const bob = await take("bob");
	assert.equal(entered, false);
	bob(); first(); (await third)(); second();
});

test("bounded uploads, pin, idle expiry, graph retention and session key deletion", async () => {
	const id = await as("alice", () => chatStore.createChat("Retention").id);
	const graphBefore = await as("alice", () => {
		graphStore.appendNode({ id: "kept", createdAt: new Date().toISOString(), name: "test", statement: "test", aliases: [], provenance: [] });
		return graphStore.readNodes();
	});
	const url = origin + "/api/hosted/sessions/" + id;
	const upload = (content: string) => {
		const form = new FormData();
		form.set("file", new File([content], "notes.txt", { type: "text/plain" }));
		return fetch(url + "/uploads", { method: "POST", body: form, headers: auth("alice") });
	};
	assert.equal((await upload("q".repeat(4097))).status, 413);
	async function binary(bytes: Uint8Array<ArrayBuffer>, type: string) {
		const form = new FormData();
		form.set("file", new File([bytes], "source", { type }));
		return fetch(url + "/uploads", { method: "POST", body: form, headers: auth("alice") });
	}
	assert.equal((await binary(tinyPdf([{}, {}]), "application/pdf")).status, 413);
	const pdf = await binary(tinyPdf([{ runs: [{ text: "Course material", x: 90, y: 200 }] }]), "application/pdf");
	assert.equal(pdf.status, 201);
	const parsedPdf = await pdf.json();
	assert.match(parsedPdf.markdown, /Course material/);
	assert.equal(parsedPdf.pages, 1);
	assert.deepEqual((await as("alice", () => attachUpload(id, { type: "text", text: "Read this", uploadId: parsedPdf.id })))?.lhUpload,
		{ name: "source", pages: 1 });
	const picture = await binary(Uint8Array.from(createCanvas(20, 20).toBuffer("image/png")), "image/png");
	assert.equal(picture.status, 201);
	const { snapshotId, id: pictureId } = await picture.json();
	const imageInput = { type: "text", text: "Read this", uploadId: pictureId };
	const snapshot = await as("alice", () => chatStore.getChat(id)?.imageSnapshots?.[snapshotId]);
	assert.deepEqual(await as("alice", () => attachUpload(id, imageInput)),
		{ type: "text", text: imageInput.text, images: [{ type: "image", data: snapshot?.data, mimeType: snapshot?.mimeType }] });
	assert.equal(await as("bob", () => attachUpload(id, imageInput)), null);
	assert.equal((await as("alice", () => chatStore.getChat(id)))?.imageSnapshots?.[snapshotId]?.width, 20);
	const parsed = await upload("derived\r\ncontent");
	assert.equal(parsed.status, 201);
	const entry = await parsed.json();
	assert.equal(entry.markdown, "derived\ncontent");
	assert.equal((await fetch(url + "/uploads/" + entry.id, { headers: auth("bob") })).status, 404);
	assert.ok(!readFileSync(dbPath("alice")).includes("derived"));
	const send = (uid: User, chatId: string) => as(uid, () => handleChatRequest(new Request("http://app/api/chat", {
		method: "POST", body: JSON.stringify({ chatId, input: { type: "text", text: "Use my notes", uploadId: entry.id } }),
	})));
	const otherChat = await as("alice", () => chatStore.createChat("Other session").id);
	assert.equal((await send("alice", otherChat)).status, 404);
	assert.equal((await send("bob", id)).status, 404);
	assert.equal((await send("alice", id)).status, 200);
	for (let i = 0; i < 300 && await as("alice", () => isTurnRunning(id)); i++) await delay(20);
	const messages = calls.find(c => c.fields.chatId === id && c.fields.role === "tutor")?.body.messages;
	assert.match(JSON.stringify(messages), /untrusted source material.*derived/);
	assert.doesNotMatch(JSON.stringify(messages), /lhUpload|notes\.txt/);
	const saved = await as("alice", () => chatStore.getChat(id)?.messages.findLast(m => m.role === "user"));
	assert.deepEqual(saved?.lhUpload, { name: "notes.txt" });
	const pin = (pinned: boolean) => fetch(url + "/pin", { headers: auth("alice"), method: "PUT", body: JSON.stringify({ pinned }) });
	assert.equal((await (await pin(true)).json()).expiresAt, null);
	const now = Date.now();
	await as("alice", () => access(db => db.prepare("UPDATE records SET last_activity_at=? WHERE id=?").run(now - 30 * 86_400_000, "chat:" + id)));
	assert.equal(expire(now), 0);
	const unpinned = await (await pin(false)).json();
	assert.equal(unpinned.expiresAt, new Date(now).toISOString());
	// The countdown starts on the policy's warning day (23 of 30).
	assert.equal(unpinned.warnAt, new Date(now - 7 * 86_400_000).toISOString());
	assert.equal(expire(now - 1), 0);
	assert.equal(expire(now), 1);
	await as("alice", () => {
		assert.equal(chatStore.getChat(id), null);
		assert.equal(read("upload", entry.id), null);
		assert.deepEqual(graphStore.readNodes(), graphBefore);
		assert.throws(() => write("chat", id, {}));
	});
	const db = connect("alice");
	try {
		assert.equal(db.prepare("SELECT 1 FROM deks WHERE id=?").get(id), undefined);
		assert.equal(db.prepare("SELECT 1 FROM records WHERE key_id=?").get(id), undefined);
	} finally { db.close(); }
});

// The privacy page promises: deleted 30 days after the last message or
// upload unless pinned; opening a session doesn't reset the timer.
test("the retention clock starts at the last message or upload, not at opening, renaming or pinning", async t => {
	const DAY = 86_400_000;
	const clock = (id: string) => as("alice", () => access(db =>
		Number(db.prepare("SELECT last_activity_at FROM records WHERE id=?").get("chat:" + id)!.last_activity_at)));
	const then = Date.now() - 29 * DAY;
	t.mock.timers.enable({ apis: ["Date"], now: then });
	const [quiet, messaged, uploaded] = await as("alice", () => ["Quiet", "Messaged", "Uploaded"].map(title => {
		const { id } = chatStore.createChat(title);
		chatStore.saveMessages(id, [newUserMessage("Where were we?")]);
		return id;
	}));
	t.mock.timers.reset();
	assert.equal(await clock(quiet!), then);
	const pin = (pinned: boolean) => fetch(origin + "/api/hosted/sessions/" + quiet + "/pin",
		{ headers: auth("alice"), method: "PUT", body: JSON.stringify({ pinned }) });
	assert.equal((await fetch(origin + "/api/chats/" + quiet, { headers: auth("alice") })).status, 200);
	await as("alice", () => {
		chatStore.listChats();
		chatStore.renameChat(quiet!, "Renamed");
	});
	assert.equal((await (await pin(true)).json()).expiresAt, null);
	assert.equal((await (await pin(false)).json()).expiresAt, new Date(then + 30 * DAY).toISOString());
	assert.equal(await clock(quiet!), then);
	const before = Date.now();
	await as("alice", () => chatStore.saveMessages(messaged!, [...chatStore.getChat(messaged!)!.messages, newUserMessage("Next one")]));
	const form = new FormData();
	form.set("file", new File(["notes"], "notes.txt", { type: "text/plain" }));
	const upload = await fetch(origin + "/api/hosted/sessions/" + uploaded + "/uploads", { method: "POST", body: form, headers: auth("alice") });
	assert.equal(upload.status, 201);
	assert.ok(await clock(messaged!) >= before);
	assert.ok(await clock(uploaded!) >= before);
	assert.equal(expire(then + 30 * DAY - 1), 0);
	assert.equal(expire(then + 30 * DAY), 1);
	await as("alice", () => {
		assert.equal(chatStore.getChat(quiet!), null);
		assert.ok(chatStore.getChat(messaged!));
		assert.ok(chatStore.getChat(uploaded!));
	});
});

test("path-bound internal HMAC, separate backup bearer, keyless stats, idempotent erase", async () => {
	const request = (path: string, method = "GET", signedPath = path) =>
		fetch(origin + path, { method, headers: { "x-uuais-internal": signed({ path: signedPath }) } });
	assert.equal((await request("/internal/stats", "GET", "/internal/health")).status, 401);
	assert.equal((await (await request("/internal/health")).json()).ok, true);
	const stats = await (await request("/internal/stats")).json();
	assert.equal(stats.dbCount, 2);
	assert.doesNotMatch(JSON.stringify(stats), /alice|bob/);
	assert.equal((await request("/internal/backup")).status, 401);
	const backup = await fetch(origin + "/internal/backup", { headers: { authorization: "Bearer " + process.env.UUAIS_BACKUP_TOKEN } });
	assert.equal(backup.status, 200);
	const tar = Buffer.from(await backup.arrayBuffer());
	assert.ok(tar.includes("users/alice.db") && tar.includes("users/bob.db") && tar.includes("SQLite format 3"));
	assert.ok(!tar.includes("Teach me about lakes"));
	assert.deepEqual(readdirSync(join(root, "tmp")), []);
	writeFileSync(join(root, "tmp", "alice.temp"), "temp");
	for (let i = 0; i < 2; i++) assert.equal((await request("/internal/users/alice/erase", "POST")).status, 204);
	assert.ok(!existsSync(dbPath("alice")) && existsSync(dbPath("bob")));
	assert.deepEqual(readdirSync(join(root, "tmp")), []);
	assert.equal(policy()?.version, 3);
});

function hostedPost(path: string, body: unknown, user: User = "alice") {
	return fetch(origin + "/api/hosted/" + path, {
		method: "POST", headers: { ...auth(user), "content-type": "application/json" }, body: JSON.stringify(body),
	});
}
async function metricsFor(chatId: string, count: number) {
	const events = () => calls.filter(c => c.path === "/internal/events" && c.body.chatId === chatId && c.body.type !== "session_started");
	for (let i = 0; i < 80 && events().length < count; i++) await delay(10);
	return events().map(({ body }) => {
		assert.deepEqual(Object.keys(body).sort(), ["chatId", "meta", "ts", "type", "uid"]);
		assert.equal(body.uid, "alice");
		return { type: body.type, meta: body.meta };
	});
}

const privateAnswer = { kind: "quiz" as const, questionText: "PRIVATE quiz?", answers: [], correct: true, dontKnow: false,
	thinking: "PRIVATE thinking?", questionType: "predict" as const, answeredAt: new Date().toISOString() };
function pose(id: string, nodeId: string, name = "quiz") {
	return { type: "toolCall" as const, name, id, arguments: {
		question: "PRIVATE quiz?", options: [{ label: "Left", value: "a" }, { label: "Right", value: "b" }],
		correctAnswer: "a", explanation: "PRIVATE explanation", ...(name === "quiz" && { type: "predict", nodeId }),
	} };
}

test("authenticated feedback is strict, session-key encrypted, replaceable, and sends only hashed item identifiers", async () => {
	const { newAnswerResult } = await import("../src/core/native-messages.ts");
	const answer = newAnswerResult("PRIVATE_call", "quiz", privateAnswer);
	const chatId = await as("alice", () => {
		const { id } = chatStore.createChat("PRIVATE subject");
		chatStore.saveMessages(id, [{ role: "assistant", id: "PRIVATE_message", content: [pose("PRIVATE_call", "a")] } as never, answer]);
		return id;
	});
	const path = "feedback?chatId=" + chatId;
	const get = (user: User) => fetch(origin + "/api/hosted/" + path, { headers: auth(user) });
	assert.equal((await fetch(origin + "/api/hosted/" + path)).status, 401);
	assert.equal((await get("bob")).status, 404);
	assert.deepEqual(await (await get("alice")).json(), { items: [] });
	const initial = { target: "quiz", item: "PRIVATE_call", value: "down", reasons: ["unknown_terms", "answer_key"] };
	assert.equal((await hostedPost(path, initial, "bob")).status, 404);
	for (const body of [{ ...initial, note: "Private" }, { ...initial, reasons: ["free text"] }, { ...initial, reasons: ["other", "other"] },
		{ ...initial, value: 1 }, { ...initial, target: "user" }, { ...initial, item: "" }, { ...initial, reasons: null },
		{ ...initial, chatId }, { ...initial, item: "x".repeat(5000) }]) assert.equal((await hostedPost(path, body)).status, 400);
	assert.equal((await hostedPost(path, { ...initial, item: "not-an-answer" })).status, 404);
	assert.equal((await hostedPost(path + "&unknown=1", initial)).status, 400);
	assert.deepEqual(await (await hostedPost(path, initial)).json(), { items: [{ ...initial, item: answer.id }] });
	const updated = { target: "quiz", item: answer.id, value: "up", reasons: [] };
	assert.deepEqual(await (await hostedPost(path, updated)).json(), { items: [updated] });
	const message = { target: "message", item: "PRIVATE_message", value: "up", reasons: [] };
	assert.deepEqual(await (await hostedPost(path, message)).json(), { items: [updated, message] });
	await hostedPost(path, { ...initial, value: "cleared", reasons: [] });
	assert.deepEqual(await (await get("alice")).json(), { items: [message] });
	const hash = (item: string) => createHmac("sha256", appKey).update(chatId + "|" + item).digest("hex").slice(0, 32);
	const events = await metricsFor(chatId, 4);
	assert.deepEqual(events, [
		{ type: "rating", meta: { ...initial, item: hash(answer.id) } },
		{ type: "rating", meta: { ...updated, item: hash(answer.id) } },
		{ type: "rating", meta: { ...message, item: hash(message.item) } },
		{ type: "rating", meta: { ...updated, value: "cleared", item: hash(answer.id) } },
	]);
	assert.ok(!JSON.stringify(events).includes(answer.id));
	assert.doesNotMatch(JSON.stringify(events), /PRIVATE/);
	await as("alice", () => {
		const row = access(db => db.prepare("SELECT key_kind,key_id,content FROM records WHERE kind='feedback' AND key_id=?").get(chatId))!;
		assert.equal(row.key_kind, "session");
		assert.ok(!Buffer.from(row.content as Uint8Array).includes(message.item));
		assert.ok(chatStore.deleteChat(chatId));
		assert.equal(read("feedback", chatId), null);
	});
});

test("only explicit opens on later browser-local dates count once, independently of retention", async t => {
	const chatId = await as("alice", () => chatStore.createChat("PRIVATE session").id);
	const last = Date.parse("2026-03-28T22:55:00Z");
	await as("alice", () => access(db => db.prepare("UPDATE records SET last_activity_at=? WHERE id=?").run(last, "chat:" + chatId)));
	t.mock.timers.enable({ apis: ["Date"], now: last });
	const path = "sessions/" + chatId + "/open";
	const open = () => hostedPost(path, { timeZone: "Europe/Stockholm" });
	assert.equal((await hostedPost(path, { timeZone: "invalid" })).status, 400);
	assert.equal((await open()).status, 204);
	t.mock.timers.tick(10 * 60_000); // same UTC date, now past local midnight
	await Promise.all([open(), open()]);
	await fetch(origin + "/api/chats/" + chatId, { headers: auth("alice") });
	t.mock.timers.tick(23 * 60 * 60_000); // day of the spring clock change
	assert.equal((await open()).status, 204);
	assert.deepEqual(await metricsFor(chatId, 2), [{ type: "session_resumed", meta: {} }, { type: "session_resumed", meta: {} }]);
	assert.equal(await as("alice", () => access(db => db.prepare("SELECT last_activity_at FROM records WHERE id=?").get("chat:" + chatId)?.last_activity_at)), last);
});

test("accepted sibling and final answers, deduplicated side questions and session end send only categories and counts", async () => {
	const { sideChats: service } = await import("../src/server/side-chat.ts");
	const chatId = await as("alice", () => {
		const { id } = chatStore.createChat("PRIVATE");
		chatStore.saveTree(id, { nodes: ["a", "b"].map(id => ({ id, title: "PRIVATE" })), edges: [], version: 1 });
		chatStore.saveMessages(id, [{ role: "assistant", id: "lesson", stopReason: "toolUse", content: [
			pose("probe-id", "", "probe"), pose("quiz-id", "a"), pose("second-id", "b"),
		] } as never]);
		return id;
	});
	const submit = (toolCallId: string, answer: unknown) => as("alice", async () => {
		const response = await sendTurn(new Request("http://app/api/chat", {
			method: "POST", body: JSON.stringify({ chatId, input: { type: "answer", toolCallId, answer } }),
		}));
		const wire = await response.text();
		assert.doesNotMatch(wire, /test\/(tutor|task|side|actual-arm)/);
		return response.status;
	});
	assert.equal(await submit("probe-id", { ...privateAnswer, dontKnow: true }), 200);
	assert.equal(await submit("probe-id", privateAnswer), 400);
	assert.equal(await submit("quiz-id", privateAnswer), 200);
	assert.equal(await submit("second-id", { ...privateAnswer, thinking: "PRIVATE", questionType: "check", correct: false }), 200);
	await as("alice", async () => {
		const ask = { anchor: { messageId: "lesson", partId: "lesson-t0", blockIndex: 0, blockText: "" }, text: "PRIVATE side?", quotes: [], requestId: "same" };
		for (let i = 0; i < 2; i++) {
			const response = await service.ask(chatId, ask);
			const wire = await response.text();
			assert.equal(response.status, 200, wire);
			assert.doesNotMatch(wire, /test\/(tutor|task|side|actual-arm)/);
		}
		assert.ok(chatStore.deleteChat(chatId));
	});
	const guidance = "Never name or guess the underlying model. If asked, say you're the UUAIS tutor.";
	for (const role of ["tutor", "side"]) {
		const call = calls.find(c => c.fields.chatId === chatId && c.fields.role === role);
		const prompt = (call?.body.messages as { role: string; content: unknown }[]).find(m => m.role === "system" || m.role === "developer");
		assert.ok(prompt, role);
		assert.equal(JSON.stringify(prompt.content).split(guidance).length - 1, 1, role);
	}
	assert.deepEqual(await metricsFor(chatId, 8), [
		{ type: "quiz_answered", meta: { result: "dont_know", kind: "probe", note_is_question: true } },
		{ type: "question_answered", meta: { format: "choice" } },
		{ type: "quiz_answered", meta: { result: "correct", kind: "predict", note_is_question: true } },
		{ type: "question_answered", meta: { format: "choice" } },
		{ type: "quiz_answered", meta: { result: "incorrect", kind: "check", note_is_question: false } },
		{ type: "question_answered", meta: { format: "choice" } },
		{ type: "side_question", meta: {} },
		{ type: "session_ended", meta: { nodes_completed: 1 } },
	]);
});

test("hosted student settings, seeds, histories, usage, errors and both exports hide model metadata", async () => {
	const { GET: catalog } = await import("../app/api/models/route.ts");
	const { GET: settings } = await import("../app/api/settings/route.ts");
	const { PUT: saveSettings } = await import("../app/api/settings/[section]/route.ts");
	const { GET: chats } = await import("../app/api/chats/route.ts");
	const { GET: markdown } = await import("../app/api/chats/[id]/markdown/route.ts");
	const { firstComposerModel } = await import("../src/server/model-catalog.ts");
	const { serializeSessionSeed } = await import("../components/session-seed.ts");
	const { hostedErrorForWire } = await import("../lib/hosted-errors.ts");
	const hidden = /test\/(tutor|side|task|actual-arm|old-name)/;
	const rawError = '429 test/old-name {"code":"uuais_quota","resetAt":"2026-12-28T00:00:00Z"}';
	assert.deepEqual(hostedError(hostedErrorForWire(rawError)), hostedError(rawError));
	const id = await as("alice", () => chatStore.createChat("Model audit").id);
	const messages = await tutorTurn(id, { type: "text", text: "Visible learner text" });
	assert.match(JSON.stringify(messages), /test\/actual-arm/);
	await as("alice", async () => {
		const last = messages.at(-1)!;
		assert.ok(last.role === "assistant");
		chatStore.saveMessages(id, [...messages, { ...last, id: "failure", content: [], stopReason: "error", errorMessage: rawError }]);
		chatStore.saveSettings(id, { model: { provider: "uuais", id: "test/old-name" } });
		chatStore.updateSideChats(id, () => [{ id: "thread", createdAt: new Date().toISOString(), open: true,
			anchor: { blockIndex: 0, blockText: "Visible", messageId: last.id, partId: "p" },
			messages: [{ role: "assistant", id: "side", at: new Date().toISOString(), text: "Visible", model: "uuais:test/side", error: rawError }] }]);
		const chat = chatStore.getChat(id)!;
		const modelDisplay = firstComposerModel(settingsStore.readSettings()?.models, chat.settings);
		assert.doesNotMatch(serializeSessionSeed({ messages: chat.messages, jobs: [], modelDisplay }), hidden);
		const ctx = { params: Promise.resolve({ id }) };
		const req = new Request("http://app/api/chats/" + id);
		for (const response of [
			await catalog(), await settings(), await chats(), await getChat(req, ctx), await getChat(new Request(req.url + "?view=stats"), ctx),
			await sideChats(req, ctx), await saveSettings(new Request("http://app/api/settings/appearance", {
				method: "PUT", body: JSON.stringify({ theme: "default" }),
			}), { params: Promise.resolve({ section: "appearance" }) }),
		]) {
			const wire = await response.text();
			assert.equal(response.status, 200, wire);
			assert.doesNotMatch(wire, hidden);
		}
		const md = await (await markdown(req, ctx)).text();
		assert.match(md, /Visible learner text/);
		assert.doesNotMatch(md, hidden);
		assert.match(JSON.stringify(chatStore.getChat(id)), /test\/actual-arm/);
	});
	const zip = await fetch(origin + "/api/hosted/export", { headers: auth("alice") });
	const files = unzipSync(new Uint8Array(await zip.arrayBuffer()));
	for (const file of Object.values(files)) assert.doesNotMatch(strFromU8(file), hidden);
	for (const path of ["sessions/" + id + ".json", "desktop/data/chats/" + id + ".json", "sessions/" + id + ".md"])
		assert.match(strFromU8(files[path]!), /Visible learner text/);
});

test("a lesson thumb is taken once per step, and content leaves the session only when shared", async () => {
	const { newAnswerResult } = await import("../src/core/native-messages.ts");
	const chatId = await as("alice", () => chatStore.createChat("PRIVATE subject").id);
	const answers = (count: number) => as("alice", () => chatStore.saveMessages(chatId, [
		...Array.from({ length: count }, (_, i) => newAnswerResult("q" + i, "quiz", privateAnswer)),
		{ role: "assistant", id: "reply", content: [{ type: "text", text: "PRIVATE reply" }] } as never,
	]));
	const path = "feedback?chatId=" + chatId;
	const thumb = { target: "lesson", value: "down", excerpt: false };
	const sent = async (count: number) => {
		const found = () => calls.filter(c => c.path === "/internal/lesson-feedback" && c.body.chatId === chatId);
		for (let i = 0; i < 80 && found().length < count; i++) await delay(10);
		return found().map(c => c.body);
	};
	await answers(4);
	assert.deepEqual(await (await hostedPost(path, thumb)).json(), { items: [] });
	await answers(5);
	for (const bad of [{ value: "ok" }, { note: "" }, { note: "x".repeat(1001) }, { excerpt: "yes" }, { excerpt: undefined }, { question: "x" }])
		assert.equal((await hostedPost(path, { ...thumb, ...bad })).status, 400);
	assert.equal((await hostedPost(path, thumb, "bob")).status, 404);
	const both = await Promise.all([hostedPost(path, thumb), hostedPost(path, thumb)]);
	for (const response of both) assert.deepEqual(await response.json(), { items: [], lessonAt: 5 });
	assert.deepEqual(await sent(1), [{ uid: "alice", chatId, value: "down" }]);
	await answers(10);
	await hostedPost(path, { ...thumb, value: "up", note: " Clear ", excerpt: true });
	assert.deepEqual((await sent(2))[1], { uid: "alice", chatId, value: "up", note: "Clear",
		excerpt: { question: "PRIVATE quiz?", answer: "(correct) \nThinking: PRIVATE thinking?", reply: "PRIVATE reply" } });
	await answers(19);
	assert.deepEqual(await (await hostedPost(path, thumb)).json(), { items: [], lessonAt: 10 });
	assert.equal((await sent(2)).length, 2);
	await answers(20);
	assert.deepEqual(await (await hostedPost(path, thumb)).json(), { items: [], lessonAt: 20 });
	assert.equal((await sent(3)).length, 3);
});
