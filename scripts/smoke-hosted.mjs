/** Run after npm run build:hosted. Only loopback URLs and disposable credentials. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes, createHmac } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { unzipSync } from "fflate";

const gatewayKey = randomBytes(32);
const keys = { a: randomBytes(32), b: randomBytes(32) };
function auth(uid) {
	const iat = Math.floor(Date.now() / 1000);
	const payload = { uid, sid: "smoke", admin: false, iat, exp: iat + 60 };
	const body = "v1." + Buffer.from(JSON.stringify(payload)).toString("base64url");
	return {
		"x-uuais-identity": body + "." + createHmac("sha256", gatewayKey).update(body).digest("base64url"),
		"x-uuais-data-key": keys[uid].toString("base64url"),
	};
}

const role = { id: "test/tutor", effort: "medium" };
const policy = {
	version: 3, updatedAt: new Date().toISOString(), killSwitch: false,
	models: { tutor: role, side: role, vision: role, background: role, safety: { ...role, mode: "shadow" } },
	allowlist: [role.id], sessions: { expireDays: 30, warnFromDay: 23 }, uploads: { maxBytes: 20000, maxPdfPages: 2 },
};
const gateway = createServer(async (req, res) => {
	if (req.url === "/ai/v1/chat/completions") {
		let data = "";
		for await (const chunk of req) data += chunk;
		const { messages } = JSON.parse(data);
		assert.ok(messages.some(m => JSON.stringify(m).includes("test question")));
		res.writeHead(200, { "content-type": "text/event-stream" });
		await wait(180);
		for (const delta of [{ role: "assistant", content: "test response" }, {}]) {
			const choices = [{ index: 0, delta, finish_reason: delta.role ? null : "stop" }];
			res.write("data: " + JSON.stringify({ id: "prod", model: role.id, object: "chat.completion.chunk", choices }) + "\n\n");
		}
		res.end("data: [DONE]\n\n");
	} else res.end(JSON.stringify(req.url === "/internal/policy" ? policy : {}));
});
async function listen(server) {
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	return server.address().port;
}

mkdirSync("tmp", { recursive: true });
const root = mkdtempSync(resolve("tmp/hosted-smoke-"));
const gatewayPort = await listen(gateway);
const probe = createServer();
const port = await listen(probe);
await new Promise(resolve => probe.close(resolve));
const base = "http://127.0.0.1:" + port;
const child = spawn(process.execPath, ["--import", "tsx", "src/hosted/server.ts"], {
	stdio: ["ignore", "inherit", "inherit"],
	env: {
		...process.env, NEXT_TELEMETRY_DISABLED: "1", NODE_ENV: "production", HOST: "127.0.0.1", PORT: String(port),
		LH_DATA_DIR: resolve(root, "legacy"), LH_AUTH_FILE: resolve(root, "auth.json"), TMPDIR: root,
		UUAIS_HOSTED: "1", UUAIS_DATA_DIR: root, UUAIS_GATEWAY_HMAC_SECRET: gatewayKey.toString("base64url"),
		UUAIS_APP_HMAC_SECRET: randomBytes(32).toString("base64url"), UUAIS_BACKUP_TOKEN: randomBytes(32).toString("base64url"),
		UUAIS_GATEWAY_INTERNAL_URL: "http://127.0.0.1:" + gatewayPort,
		UUAIS_ATLAS_DIR: resolve("plugins/course-selector/tests/fixtures/atlas"),
	},
});
async function request(path, uid, body, expected = 200) {
	const response = await fetch(base + path, {
		headers: uid ? auth(uid) : {}, ...(body && { method: "POST", body: JSON.stringify(body) }),
		signal: AbortSignal.timeout(30_000),
	});
	assert.equal(response.status, expected, path + " returned " + response.status);
	return response;
}

try {
	for (let i = 0; i < 200; i++) {
		if (child.exitCode !== null) throw new Error("Unsuccessful startup");
		try { await request("/", null, null, 401); break; }
		catch (error) { if (error.cause?.code !== "ECONNREFUSED") throw error; await wait(150); }
	}
	await request("/api/chats", null, null, 401);
	const page = await (await request("/", "a")).text();
	const script = page.match(/src="(\/_next\/static\/[^"]+\.js)"/);
	assert.ok(script);
	assert.equal((await request(script[1], "a")).headers.get("cache-control"), "public, max-age=31536000, immutable");
	await request("/settings", "a");
	for (const url of ["/api/activity", "/api/models", "/api/graph", "/api/graph/status", "/api/graph/render-settings"])
		await request(url, "a");
	const settings = await (await request("/api/settings", "a")).json();
	// Students never see which model teaches them.
	assert.ok(settings.settings);
	assert.equal(settings.settings.models, undefined);
	const a = await (await request("/api/chats", "a", { title: "production smoke" })).json();
	assert.ok(a.id);
	const path = "/api/chats/" + a.id;
	await request(path, "b", null, 404);
	await request("/api/jobs?chatId=" + a.id, "b", null, 404);
	await request("/api/activity/abort", "b", { kind: "turn", id: a.id }, 404);
	await request("/api/graph/coverage/extract", "b", { chatId: a.id }, 404);
	await request("/api/plugins", "a", null, 403);
	await request("/api/keys", "a", null, 403);
	await request("/api/settings/agent", "a", null, 403);
	await request(path, "a");
	const pageA = await (await request("/chat/" + a.id, "a")).text();
	assert.ok(pageA.includes("production smoke"));
	await request("/api/chat", "a", { chatId: a.id, input: { type: "text", text: "test question" } });
	await request(path + "/stream", "b", null, 404);
	const transcript = await (await request(path + "/stream", "a")).text();
	assert.match(transcript, /\[DONE\]/);
	assert.ok((await (await request(path, "a")).text()).includes("test response"));
	await Promise.all(Array.from({ length: 12 }, async (_, i) => {
		const { chats } = await (await request("/api/chats", i % 2 ? "b" : "a")).json();
		assert.equal(chats.length, i % 2 ? 0 : 1);
		if (i % 2 === 0) {
			assert.equal(chats[0].id, a.id);
			assert.equal(chats[0].pinned, false);
			assert.ok(Date.parse(chats[0].expiresAt) > Date.now());
		}
	}));
	const form = new FormData();
	form.set("file", new File(["Example attachment"], "source.txt", { type: "text/plain" }));
	const url = "/api/hosted/sessions/" + a.id + "/uploads";
	const upload = await fetch(base + url, { method: "POST", body: form, headers: auth("a"), signal: AbortSignal.timeout(30_000) });
	assert.equal(upload.status, 201);
	const entry = await upload.json();
	await request(url + "/" + entry.id, "b", null, 404);
	// A quiet notification stream can take one heartbeat before headers flush.
	const events = await fetch(base + "/api/events", { headers: auth("b"), signal: AbortSignal.timeout(90_000) });
	assert.equal(events.status, 200);
	const reader = events.body.getReader();
	await request("/api/chat", "a", { chatId: a.id, input: { type: "text", text: "test question two", uploadId: entry.id } });
	await (await request(path + "/stream", "a")).text();
	const after = await (await request(path, "a")).text();
	assert.ok(after.includes("Example attachment"));
	await request("/api/chats", "b", { title: "second student" });
	let received = "";
	try {
		while (!received.includes("event: chats-changed")) {
			const frame = await reader.read();
			assert.ok(!frame.done);
			received += new TextDecoder().decode(frame.value);
		}
		assert.ok(!received.includes(a.id) && !received.includes("turn-started") && !received.includes("turn-settled"));
	} finally { await reader.cancel(); }
	// Course selector: the page, the Setup hand-over and sealed per-student choices.
	assert.ok((await (await request("/courses", "a")).text()).includes("My courses"));
	const setup = await fetch(base + "/?setup=course", { headers: auth("a"), redirect: "manual", signal: AbortSignal.timeout(30_000) });
	assert.equal(setup.status, 307);
	assert.equal(new URL(setup.headers.get("location"), base).pathname, "/courses");
	let courses;
	for (let i = 0; i < 100 && (courses = await (await request("/api/hosted/courses/state", "a")).json()).loading; i++) await wait(100);
	assert.equal(courses.error, null);
	assert.equal(courses.source.counts.courses, 3);
	await request("/api/hosted/courses/enrol", "a", { ref: "se/uu/1MA013", term: null });
	assert.equal((await (await request("/api/hosted/courses/state", "a")).json()).progress.enrolments.length, 1);
	assert.equal((await (await request("/api/hosted/courses/state", "b")).json()).progress.enrolments.length, 0);
	const zip = await request("/api/hosted/export", "a");
	const exported = unzipSync(new Uint8Array(await zip.arrayBuffer()));
	assert.ok(exported["sessions/" + a.id + ".json"]);
	assert.equal(JSON.parse(new TextDecoder().decode(exported["courses.json"])).enrolments[0].ref, "se/uu/1MA013");
	assert.ok(!existsSync(resolve(root, "legacy")) && !existsSync(resolve(root, "auth.json")));
	console.log("Hosted production smoke passed");
} finally {
	if (child.exitCode === null && child.signalCode === null) {
		const exit = once(child, "exit");
		child.kill("SIGTERM");
		const force = setTimeout(() => child.kill("SIGKILL"), 5_000);
		await exit;
		clearTimeout(force);
	}
	gateway.closeAllConnections();
	gateway.close();
	rmSync(root, { force: true, recursive: true });
}
