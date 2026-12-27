/** Debug mode: recording, repeating, editing and rewinding, for the owner's own sessions only. */
import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, test } from "node:test";
import { difference, previousCall, speed, warnings, type CallDetail, type DebugCall, type DebugTurn, type Transcript } from "../lib/hosted-debug.ts";
import type { LhMessage } from "../src/core/native-messages.ts";

const root = mkdtempSync(join(tmpdir(), "debug-"));
const gatewayKey = randomBytes(32);
Object.assign(process.env, {
	UUAIS_HOSTED: "1", UUAIS_DATA_DIR: root, LH_DATA_DIR: join(root, "legacy"), LH_AUTH_FILE: join(root, "auth.json"), LH_UPDATE_FLUSH_MS: "1",
	UUAIS_GATEWAY_INTERNAL_URL: "http://gateway.invalid", UUAIS_APP_HMAC_SECRET: randomBytes(32).toString("base64url"), UUAIS_GATEWAY_HMAC_SECRET: gatewayKey.toString("base64url"),
});
Object.assign(globalThis, { __uuaisPolicy: {
	uploads: { maxBytes: 1e6, maxPdfPages: 10 }, sessions: { expireDays: 30, warnFromDay: 23 }, killSwitch: false,
	models: { vision: { id: "test/vision" }, side: { id: "test/side" }, tutor: { id: "test/tutor", effort: "low" }, background: { id: "test/task" }, safety: { mode: "shadow" } },
	allowlist: ["test/vision", "test/side", "test/tutor", "test/task"],
} });
const { lease, tenant, tenantState } = await import("../src/hosted/tenant.ts");
const { access, closeDatabases, ids, read } = await import("../src/hosted/db.ts");
const { guarded } = await import("../src/hosted/entry.ts");
const { debugGranted } = await import("../src/hosted/auth.ts");
const { student } = await import("../src/hosted/student.ts");
const { removeSession } = await import("../src/hosted/stores.ts");
const { expire } = await import("../src/hosted/maintenance.ts");
const { listCalls, readStream, recordCall, storageLimit, withPrompt } = await import("../src/hosted/debug.ts");
const { handleChatRequest, isTurnRunning } = await import("../src/server/index.ts");
const { beginTurn, endTurn } = await import("../src/server/turn-liveness.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { newUserMessage, toLlmMessages } = await import("../src/core/native-messages.ts");
const { createTree } = await import("../src/core/plan-tree.ts");

const owner = lease("owner", randomBytes(32), 600_000, undefined, true);
const plain = lease("plain", randomBytes(32), 600_000);
const original = globalThis.fetch;
after(() => { globalThis.fetch = original; owner.release(); plain.release(); closeDatabases(); rmSync(root, { recursive: true, force: true }); });

interface Sent { path: string; claims: any; body: any; headers: Headers }
const sent: Sent[] = [];
let respond: (sent: Sent) => Response = () => reply("Hello");
let refuse = false;
beforeEach(() => { sent.length = 0; respond = () => reply("Hello"); refuse = false; });
globalThis.fetch = async (url, init) => {
	const request = new Request(url, init);
	const path = new URL(request.url).pathname;
	const token = request.headers.get("x-uuais-app-auth") ?? request.headers.get("x-uuais-internal")!;
	const entry = { path, claims: JSON.parse(Buffer.from(token.split(".")[1]!, "base64url").toString()), body: JSON.parse(await request.text() || "{}"), headers: request.headers };
	sent.push(entry);
	if (path === "/internal/safety") return Response.json({ action: "none", category: "ok", mode: "shadow" });
	if (path === "/internal/debug/models") return Response.json({ models: ["test/tutor", "test/other"] });
	if (path === "/internal/debug/exclude") return refuse ? new Response(null, { status: 500 }) : Response.json({ ok: true });
	if (path !== "/ai/v1/chat/completions") return Response.json({});
	return respond(entry);
};
const info = { receivedAt: 5, keySource: "uuais", arm: "b", attempts: [{ model: "real/model", startedAt: 6, headersAt: 9, status: 200, body: { reasoning: { effort: "high" } }, sent: { authorization: "[hidden]" }, received: { "x-generation-id": "gen" } }] };
const usage = { prompt_tokens: 5000, completion_tokens: 40, cost: 0.002, prompt_tokens_details: { cached_tokens: 0 }, completion_tokens_details: { reasoning_tokens: 10 } };
function reply(content: string | { tool: string; args: string }, finish = "stop", debug: unknown = info) {
	const delta = typeof content === "string" ? { role: "assistant", reasoning: "Hm. ", content } : { role: "assistant", tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: content.tool, arguments: content.args } }] };
	const line = (fields: object) => "data: " + JSON.stringify({ id: "gen-1", object: "chat.completion.chunk", model: "real/model", provider: "Host", ...fields }) + "\n\n";
	return new Response(": waiting\n\n" + line({ choices: [{ index: 0, delta, finish_reason: null }] }) + line({ choices: [{ index: 0, delta: {}, finish_reason: finish }], usage }) + "data: [DONE]\n\n",
		{ headers: { "content-type": "text/event-stream", ...(debug ? { "x-uuais-debug": Buffer.from(JSON.stringify(debug)).toString("base64url") } : {}) } });
}
const api = (path: string, method = "GET", body?: unknown) => {
	const url = "http://app/api/hosted/debug/" + path;
	return student(new Request(url, { method, ...(body !== undefined && { body: JSON.stringify(body), headers: { "content-type": "application/json" } }) }), new URL(url).pathname);
};
const json = async <T>(response: Response | Promise<Response>, status = 200): Promise<T> => {
	const got = await response;
	assert.equal(got.status, status, await got.clone().text());
	return got.json() as Promise<T>;
};
const until = async (done: () => unknown) => { for (let i = 0; i < 400 && !await done(); i++) await new Promise(r => setTimeout(r, 5)); assert.ok(await done()); };
async function say(chatId: string, text: string) {
	const response = await handleChatRequest(new Request("http://app/api/chat", { method: "POST", body: JSON.stringify({ chatId, input: { type: "text", text } }), headers: { "content-type": "application/json" } }));
	assert.equal(response.status, 200, await response.clone().text());
	await response.arrayBuffer();
	await until(() => !isTurnRunning(chatId));
}
const calls = (chat?: string) => json<{ calls: DebugCall[]; turns: DebugTurn[]; title: string }>(api("calls" + (chat ? "?chat=" + chat : "")));
const transcript = (chat: string) => json<Transcript>(api(`sessions/${chat}/transcript`));
const change = (chat: string, body: unknown) => api(`sessions/${chat}/transcript`, "PUT", body);

test("records the whole call and shows it only in debug mode", () => owner.run(async () => {
	const { id } = chatStore.createChat("Eigenvalues");
	await say(id, "What is an eigenvalue?");
	const { calls: list, turns, title } = await calls(id);
	assert.equal(title, "Eigenvalues");
	const call = list.find(entry => entry.role === "tutor")!;
	assert.deepEqual([call.state, call.model, call.provider, call.generation, call.finish, call.status, call.gateway?.arm], ["done", "real/model", "Host", "gen-1", "stop", 200, "b"]);
	assert.deepEqual(call.usage, { input: 5000, cached: 0, cacheWrite: 0, output: 40, reasoning: 10, cost: 0.002 });
	assert.ok(call.at <= call.headersAt! && call.headersAt! <= call.firstAt! && call.firstAt! <= call.endAt!);
	assert.deepEqual(list.find(entry => entry.role === "safety")?.result, { action: "none", category: "ok", mode: "shadow" });
	assert.deepEqual([turns.length, turns[0]!.input, turns[0]!.stop], [1, "text", "stop"]);

	const detail = await json<CallDetail>(api("calls/" + call.id));
	const wire = sent.find(entry => entry.path.startsWith("/ai"))!;
	assert.equal(wire.claims.debug, true);
	assert.deepEqual([detail.messages, detail.tools], [wire.body.messages, wire.body.tools]);
	assert.deepEqual(detail.call.body, Object.fromEntries(Object.entries(wire.body).filter(([key]) => key !== "messages" && key !== "tools")));
	assert.deepEqual(detail.reply, { text: "Hello", thinking: "Hm. ", tools: [] });
	assert.match(detail.raw!.map(([, text]) => text).join(""), /^: waiting[\s\S]*\[DONE\]/);
	// The signed token would let its holder spend the account's allowance.
	assert.doesNotMatch(JSON.stringify(detail), new RegExp(wire.headers.get("x-uuais-app-auth")!.slice(0, 40)));
	assert.equal(detail.call.sent["x-uuais-app-auth"], "[hidden]");
	assert.ok(!JSON.stringify(detail.call.received).includes(Buffer.from(JSON.stringify(info)).toString("base64url")));

	// The same sign-in without the right, and every other account, sees nothing at all.
	const scope = { ...tenant.getStore()!, debug: false };
	await tenant.run(scope, async () => {
		for (const path of ["calls", "calls/" + call.id, "models", `sessions/${id}/transcript`, `sessions/${id}/export`]) assert.equal((await api(path)).status, 404);
		const before = sent.length;
		await say(id, "And an eigenvector?");
		assert.equal(sent.slice(before).find(entry => entry.path.startsWith("/ai"))!.claims.debug, undefined);
		assert.equal(ids("debug-call", id).length, 2);
	});
	const file = JSON.parse(await (await api(`sessions/${id}/export`)).text());
	assert.deepEqual([file.calls.length, file.turns.length], [2, 1]);
	await plain.run(async () => { assert.equal((await api("calls")).status, 404); });
}));

test("the page and the right come only from a signed identity", async () => {
	const token = (fields: object) => {
		const iat = Math.floor(Date.now() / 1000);
		const body = "v1." + Buffer.from(JSON.stringify({ uid: "web", sid: "s", admin: true, iat, exp: iat + 60, ...fields })).toString("base64url");
		return body + "." + createHmac("sha256", gatewayKey).update(body).digest("base64url");
	};
	assert.deepEqual([token({ debug: true }), token({}), token({ debug: "true" }), token({ debug: true }) + "x", null].map(debugGranted), [true, false, false, false, false]);
	const { createServer } = await import("node:http");
	const server = createServer(guarded(async (_req, res) => { res.end(String(tenant.getStore()?.debug)); }));
	await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
	const get = (path: string, fields: object) => original(`http://127.0.0.1:${(server.address() as { port: number }).port}${path}`, { headers: { "x-uuais-identity": token(fields), "x-uuais-data-key": Buffer.alloc(32, 7).toString("base64url") } });
	try {
		Object.assign(globalThis, { __uuaisPolicyFetchedAt: Date.now() });
		assert.equal(await (await get("/debug/chat_1", { debug: true })).text(), "true");
		assert.equal((await get("/debug", {})).status, 403);
		assert.equal((await get("/api/hosted/debug/calls", {})).status, 404);
		assert.equal(await (await get("/settings", {})).text(), "false");
	} finally { server.closeAllConnections(); server.close(); }
});

test("recording never changes or breaks the call", () => owner.run(async () => {
	const init = { method: "POST", body: JSON.stringify({ model: "m", messages: [{ role: "user", content: "x" }] }) };
	const failed = recordCall({ role: "side" }, init)!;
	failed.fail(new TypeError("fetch failed"));
	const refused = recordCall({ role: "side" }, init)!.follow(Response.json({ error: { code: "uuais_quota" } }, { status: 429 }));
	assert.deepEqual([refused.status, await refused.json()], [429, { error: { code: "uuais_quota" } }]);
	const stopped = recordCall({ role: "side" }, init)!.follow(reply("Hello", "stop", null));
	await stopped.body!.cancel();
	// A body that isn't JSON is still sent. It just can't be shown.
	const odd = recordCall({ role: "side" }, { body: "not json" })!.follow(new Response("ok"));
	assert.equal(await odd.text(), "ok");
	const mine = (await calls()).calls.filter(call => call.role === "side");
	assert.deepEqual(mine.map(call => call.state).sort(), ["cancelled", "done", "failed", "failed"]);
	assert.match(mine.find(call => call.status === 429)!.error!, /uuais_quota/);
	assert.equal(recordCall({ role: "side", chatId: "gone" }, init) && listCalls("gone").calls.length, 0);
	plain.run(() => assert.equal(recordCall({ role: "side" }, init), undefined));
}));

test("a call is saved in full even if the turn releases its key at the last byte", async () => {
	const key = randomBytes(32);
	const turn = lease("racer", Buffer.from(key), 60_000, undefined, true);
	const reader = turn.run(() => recordCall({ role: "side" }, { body: '{"messages":[]}' })!.follow(reply("Hello")).body!.getReader());
	let text = "";
	while (!text.includes("[DONE]")) text += new TextDecoder().decode((await reader.read()).value);
	turn.release();
	await reader.cancel();
	const later = lease("racer", key, 60_000, undefined, true);
	try { later.run(() => assert.deepEqual(listCalls().calls.map(call => [call.state, call.finish, call.usage?.output]), [["done", "stop", 40]])); }
	finally { later.release(); }
});

test("repeats a call with another model without touching the session", () => owner.run(async () => {
	const { id } = chatStore.createChat("Repeat");
	await say(id, "Explain it");
	const call = (await calls(id)).calls.find(entry => entry.role === "tutor")!;
	const saved = JSON.stringify(read("chat", id));
	assert.deepEqual(await json(api("models")), { models: ["test/tutor", "test/other"] });
	sent.length = 0;
	respond = () => reply({ tool: "probe", args: '{"broken' }, "tool_calls");
	const { id: next } = await json<{ id: string }>(api(`calls/${call.id}/replay`, "POST", { model: "test/other", effort: "high", prompt: "Be brief." }), 202);
	const again = async () => (await calls(id)).calls.find(entry => entry.id === next);
	await until(async () => (await again())?.state === "done");
	const wire = sent.find(entry => entry.path.startsWith("/ai"))!;
	assert.deepEqual([wire.claims.replay, wire.claims.role, wire.claims.chatId], [{ model: "test/other", effort: "high" }, "tutor", id]);
	assert.match(JSON.stringify(wire.body.messages[0]), /Be brief\./);
	assert.deepEqual(wire.body.messages.slice(1), (await json<CallDetail>(api("calls/" + call.id))).messages.slice(1));
	assert.equal((await again())!.replayOf, call.id);
	assert.deepEqual(warnings((await again())!, []).map(entry => entry.title), ["A tool call was broken."]);
	assert.equal(JSON.stringify(read("chat", id)), saved);
	for (const bad of [{ model: "x" }, { model: "x", effort: "max" }, { model: "x", effort: "low", extra: 1 }]) assert.equal((await api(`calls/${call.id}/replay`, "POST", bad)).status, 400);
	assert.equal((await api("calls/none/replay", "POST", { model: "x", effort: "low" })).status, 404);
}));

/** A lesson with a plan, a rewritten plan and a question that waits. */
function lesson() {
	const { id } = chatStore.createChat("Lesson");
	const stamp = { api: "x", provider: "uuais", model: "m", stopReason: "toolUse", timestamp: 1, usage: {} };
	const plan = (n: number) => createTree([{ id: "a", title: "A" + n }, { id: "b", title: "B" + n }] as never, [{ from: "a", to: "b" }] as never);
	const call = (msg: string, callId: string, name: string, args: object, text = "") => ({ id: msg, role: "assistant", content: [...(text ? [{ type: "text", text }] : []), { type: "toolCall", id: callId, name, arguments: args }], ...stamp });
	const result = (msg: string, callId: string, name: string, details: object) => ({ id: msg, role: "toolResult", toolCallId: callId, toolName: name, content: [{ type: "text", text: "ok" }], details, isError: false, timestamp: 1 });
	const block = (msg: string, planCallId: string) => ({ id: msg, role: "custom", customType: "plan-block", content: "", display: true, details: { planCallId, block: {} }, timestamp: 1 });
	const messages = [
		{ ...newUserMessage("Teach me", [{ type: "image", data: "UElDVFVSRQ==", mimeType: "image/png" }]), id: "u1" },
		call("a1", "p1", "plan_init", { mermaid: "1" }, "Here is a plan"), result("r1", "p1", "plan_init", { ok: true, tree: plan(1) }), block("b1", "p1"),
		{ ...newUserMessage("Change it"), id: "u2" },
		call("a2", "p2", "plan_init", { mermaid: "2" }), result("r2", "p2", "plan_init", { ok: true, tree: plan(2) }), block("b2", "p2"),
		{ id: "a3", role: "assistant", content: [{ type: "thinking", thinking: "secret", thinkingSignature: "sig" }, { type: "text", text: "Now a question" }], ...stamp, stopReason: "stop" },
	] as unknown as LhMessage[];
	chatStore.saveMessages(id, messages);
	chatStore.saveTree(id, plan(2));
	const thread = (messageId: string) => ({ id: "t-" + messageId, anchor: { messageId, partId: "p", blockIndex: 0, blockText: "" }, createdAt: "", messages: [] });
	chatStore.updateSideChats(id, () => [thread("a1"), thread("a3")] as never);
	return { id, messages, plan };
}
const keep = (...list: string[]) => list.map(id => ({ id }));

test("rewinding restores the lesson plan and can be undone", () => owner.run(async () => {
	const { id, messages, plan } = lesson();
	const start = await transcript(id);
	assert.deepEqual([start.messages.length, start.versions], [9, []]);
	assert.match(JSON.stringify(start.messages[0]), /\[picture 1\]/);
	assert.doesNotMatch(JSON.stringify(start), /UElDVFVSRQ/);

	const back = await json<Transcript>(change(id, { revision: start.revision, messages: keep("u1", "a1", "r1", "b1", "u2") }));
	assert.deepEqual(back.messages.map(message => message.id), ["u1", "a1", "r1", "b1", "u2"]);
	assert.deepEqual(back.versions.map(({ label, messages }) => [label, messages]), [["Before removing 4 messages", 9]]);
	const record = chatStore.getChat(id)!;
	assert.deepEqual(record.tree, plan(1));
	assert.deepEqual(record.messages, messages.slice(0, 5));
	assert.deepEqual(record.sideChats?.map(thread => thread.id), ["t-a1"]);
	assert.deepEqual(sent.filter(entry => entry.path === "/internal/debug/exclude").map(entry => entry.body), [{ uid: "owner", chatId: id }]);

	// Before the plan there was none. Its card goes with the call that made it.
	const early = await json<Transcript>(change(id, { revision: back.revision, messages: keep("u1", "b1") }));
	assert.deepEqual([early.messages.map(message => message.id), chatStore.getChat(id)!.tree], [["u1"], undefined]);

	const undone = await json<Transcript>(change(id, { revision: early.revision, version: back.versions[0]!.id }));
	assert.deepEqual([undone.messages.length, undone.versions.length], [9, 3]);
	const again = chatStore.getChat(id)!;
	assert.deepEqual([again.messages, again.tree, again.sideChats?.length], [messages, plan(2), 2]);
}));

test("editing changes only what was asked, and refuses what the app or a provider would choke on", () => owner.run(async () => {
	const { id, messages } = lesson();
	const { revision, messages: shown } = await transcript(id);
	const all = (edit: Record<string, unknown>) => shown.map(({ id: key }) => ({ id: key, ...(key in edit && { message: edit[key] }) }));
	const refused = async (body: object, status = 400) => {
		const { error } = await json<{ error: string }>(change(id, { revision, ...body }), status);
		assert.deepEqual(chatStore.getChat(id)!.messages, messages);
		return error;
	};
	assert.match(await refused({ messages: keep("u1", "r1") }), /no tool call before it/);
	assert.match(await refused({ messages: keep("a1", "u1", "r1") }), /change places/);
	assert.match(await refused({ messages: [] }), /at least one/);
	assert.match(await refused({ messages: keep("u1", "nope") }, 409), /Reload/);
	assert.match(await refused({ revision: "old", messages: keep("u1") }, 409), /Reload/);
	assert.match(await refused({ messages: all({ a3: { content: "text" } }) }), /shape/);
	assert.match(await refused({ messages: all({ u1: { content: [{ type: "image", data: "bmV3", mimeType: "image/png" }] } }) }), /picture/);
	const r1 = shown.find(message => message.id === "r1")!;
	assert.match(await refused({ messages: all({ r1: { ...r1, details: { ok: true, tree: {} } } }) }), /plan or a card/);
	const running = tenantState("sideRuns", () => new Map());
	running.set(id + "\u0000t-a1", { answerId: "x", text: "", updatedAt: "" });
	assert.match(await refused({ messages: keep("u1") }, 409), /writing/);
	running.clear();
	refuse = true;
	assert.match(await refused({ messages: keep("u1") }, 502), /nothing was changed/);
	refuse = false;
	assert.ok(beginTurn(id));
	assert.match(await refused({ messages: keep("u1") }, 409), /writing/);
	endTurn(id);
	assert.equal((await transcript(id)).versions.length, 0);

	const a3 = shown.at(-1)!, u1 = shown[0]!;
	const thinking = { type: "thinking", thinking: "other", thinkingSignature: "sig" };
	await json(change(id, { revision, messages: all({
		u1: { ...u1, content: (u1.content as { type: string }[]).map(part => part.type === "text" ? { type: "text", text: "Teach me slowly" } : part), timestamp: 99 },
		a3: { ...a3, model: "forged", content: [thinking, { type: "text", text: "Edited" }] },
	}) }));
	const now = chatStore.getChat(id)!.messages;
	assert.deepEqual(now.slice(1, 8), messages.slice(1, 8));
	assert.match(JSON.stringify(now[0]), /Teach me slowly.*UElDVFVSRQ|UElDVFVSRQ.*Teach me slowly/);
	assert.equal((now[0] as { timestamp: number }).timestamp, (messages[0] as { timestamp: number }).timestamp);
	assert.deepEqual(now[8], { ...messages[8], content: [{ type: "thinking", thinking: "other" }, { type: "text", text: "Edited" }] });
	assert.match(JSON.stringify(toLlmMessages(now)), /Edited/);
}));

test("the edited transcript and prompt are what the tutor gets next", () => owner.run(async () => {
	const { id } = chatStore.createChat("Next");
	await say(id, "First question");
	let state = await transcript(id);
	const answer = state.messages.at(-1)!;
	state = await json<Transcript>(change(id, { revision: state.revision, messages: state.messages.map(({ id: key }) => key === answer.id
		? { id: key, message: { content: [{ type: "text", text: "A planted answer" }] } } : { id: key }) }));
	state = await json<Transcript>(change(id, { revision: state.revision, prompt: "You are a pirate." }));
	assert.deepEqual([state.prompt, state.versions.length], ["You are a pirate.", 2]);
	sent.length = 0;
	await say(id, "Second question");
	const wire = sent.find(entry => entry.path.startsWith("/ai"))!.body;
	assert.match(JSON.stringify(wire.messages[0]), /You are a pirate\./);
	assert.match(JSON.stringify(wire.messages), /A planted answer/);
	assert.doesNotMatch(JSON.stringify(wire.messages), /Hello/);
	assert.equal((await calls(id)).calls.find(call => call.role === "tutor")!.promptReplaced, true);
	state = await transcript(id);
	state = await json<Transcript>(change(id, { revision: state.revision, prompt: null }));
	assert.equal(state.prompt, null);
	const parts = withPrompt(JSON.stringify({ messages: [{ role: "system", content: [{ type: "text", text: "a" }, { type: "text", text: "b", cache_control: { type: "ephemeral" } }] }] }), "c");
	assert.deepEqual(JSON.parse(parts).messages, [{ role: "system", content: [{ type: "text", text: "c", cache_control: { type: "ephemeral" } }] }]);
}));

test("recordings go with their session, after 30 days and when there are too many", () => owner.run(async () => {
	const { id } = lesson();
	const { revision } = await transcript(id);
	await json(change(id, { revision, messages: keep("u1") }));
	await json(change(id, { revision: (await transcript(id)).revision, prompt: "Kept" }));
	await say(id, "Hi");
	const count = () => access(db => Number(db.prepare("SELECT count(*) AS n FROM records WHERE key_kind='debug' AND key_id=?").get(id)!.n));
	assert.ok(count() > 5);
	access(db => db.prepare("UPDATE records SET last_activity_at=1 WHERE key_kind='debug' AND key_id=?").run(id));
	expire();
	assert.equal(count(), 1); // the prompt is a setting, not a recording
	const limit = storageLimit.bytes;
	storageLimit.bytes = 20_000;
	try { for (let i = 0; i < 6; i++) recordCall({ role: "side", chatId: id }, { body: JSON.stringify({ messages: [{ role: "user", content: randomBytes(4000).toString("hex") }] }) })!.follow(reply("x")); }
	finally { storageLimit.bytes = limit; }
	assert.ok(access(db => Number(db.prepare("SELECT sum(length(content)) AS n FROM records WHERE key_kind='debug'").get()!.n)) <= 20_000);
	const latest = (await calls(id)).calls[0]!;
	assert.ok((await json<CallDetail>(api("calls/" + latest.id))).messages[0]);
	removeSession(id);
	assert.equal(count(), 0);
}));

test("warnings point at the cause", () => {
	const message = (key: string, role = "user") => ({ key, ref: key, role, chars: 1 });
	const make = (id: string, at: number, fields: Partial<DebugCall> = {}): DebugCall => ({ id, chatId: "c", at, role: "tutor", state: "done", body: {}, messages: [message("s", "system"), message("a")], toolNames: ["quiz"], sent: {}, model: "m", provider: "H",
		firstAt: at + 1000, endAt: at + 3000, replyChars: 5, usage: { input: 5000, cached: 4900, cacheWrite: 0, output: 100, reasoning: 0 }, ...fields });
	const first = make("1", 0);
	const miss = { input: 5200, cached: 0, cacheWrite: 0, output: 1, reasoning: 0 };
	const next = (fields: Partial<DebugCall>) => make("2", 10_000, { messages: [...first.messages, message("b")], ...fields });
	const text = (call: DebugCall, ...all: DebugCall[]) => warnings(call, [first, call, ...all]).map(entry => entry.title + " " + entry.text).join("\n");
	assert.equal(text(next({})), "");
	assert.match(text(next({ usage: miss, messages: [message("s2", "system"), message("a")] })), /The system prompt differs/);
	assert.match(text(next({ usage: miss, messages: [message("s", "system"), message("z")] })), /Message 2 \(user\) differs/);
	assert.match(text(next({ usage: miss, provider: "Other" })), /the host did: H before, Other now/);
	assert.match(text(next({ usage: miss })), /did not reuse it/);
	assert.match(text(next({ usage: miss, tools: message("t", "tools") })), /tool definitions differ/);
	assert.equal(text(make("2", 600_000, { usage: miss })), ""); // expired, as expected
	assert.match(text(next({ firstAt: 16_200 }), make("3", 1), make("4", 2)), /6\.2 s, against 1\.0 s/);
	assert.match(text(next({ finish: "length" })), /cut off/);
	assert.match(text(next({ replyChars: 0 })), /empty/);
	assert.match(text(next({ toolCalls: [{ name: "rm", valid: true }] })), /wasn’t given/);
	assert.match(text(next({ gateway: { receivedAt: 0, attempts: [{ model: "x", startedAt: 0, status: 503, body: {}, sent: {} }, { model: "y", startedAt: 0, body: {}, sent: {} }] } })), /x answered 503, so y wrote/);
	assert.deepEqual([speed(first), previousCall(next({}), [first])?.id, difference(first, next({})).kind], [50, "1", "none"]);
	const seen = readStream([[1, 'data: {"choices":[{"delta":{"reasoning":"h'], [2, 'm"}}]}\ndata: {"choices":[{"delta":{"content":"x"}}]}\n'], [3, "data: [DONE]\n"]]);
	assert.deepEqual([seen.firstAt, seen.answerAt, seen.reply.thinking, seen.reply.text], [2, 2, "hm", "x"]);
});
