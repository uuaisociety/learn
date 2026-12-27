/** The debug page: what it shows, and exactly what it sends back. */
import React, { act } from "react";
import assert from "node:assert/strict";
import { test } from "node:test";
import { lineDiff, messageText, type CallDetail, type DebugCall, type Transcript } from "../lib/hosted-debug.ts";

process.env.LH_HOSTED = "1";
Object.assign(globalThis, { React });
const { mountPluginChrome } = await import("./helpers/plugin-chrome.tsx"); // after LH_HOSTED: it loads the message renderer
const { DebugPage } = await import("../components/hosted/debug.tsx");
const { DebugLink } = await import("../components/hosted/debug-link.tsx");
const settle = (ms = 20) => act(async () => { await new Promise(resolve => setTimeout(resolve, ms)); });

const key = (text: string, role: string) => ({ key: text, ref: text, role, chars: text.length });
const at = Date.UTC(2026, 11, 27, 12);
const call = (id: string, from: number, more: Partial<DebugCall> = {}): DebugCall => ({
	id, chatId: "chat_1", at: at + from, role: "tutor", state: "done", body: { model: "m" }, messages: [key("prompt", "system"), key("hi", "user")], toolNames: ["quiz"], tools: key("tools", "tools"),
	sent: { authorization: "[hidden]" }, model: "lab/luna", provider: "Host", firstAt: at + from + 400, answerAt: at + from + 500, endAt: at + from + 1400, finish: "stop", replyChars: 5,
	usage: { input: 5000, cached: 4000, cacheWrite: 0, output: 100, reasoning: 10, cost: 0.02 }, ...more,
});
const words: Record<string, object> = { prompt: { role: "system", content: "Be kind.\nAsk." }, prompt2: { role: "system", content: "Be brief.\nAsk." }, hi: { role: "user", content: "Hello there" } };

function server() {
	const calls = [call("two", 5000, { messages: [key("prompt2", "system"), key("hi", "user")], usage: { input: 5000, cached: 0, cacheWrite: 0, output: 100, reasoning: 10 } }), call("one", 0)];
	const sent: { path: string; body: any }[] = [];
	const transcript: Transcript = { revision: "r1", title: "Lesson", running: false, prompt: null, versions: [], messages: [
		{ id: "u1", role: "user", content: [{ type: "text", text: "Teach me" }] }, { id: "a1", role: "assistant", content: [{ type: "text", text: "Fine" }] },
		{ id: "u2", role: "user", content: [{ type: "text", text: "More" }] }, { id: "a2", role: "assistant", content: [{ type: "text", text: "No" }] } ] };
	const detail = (entry: DebugCall): CallDetail => ({ call: entry, messages: entry.messages.map(message => words[message.ref]), tools: [{ function: { name: "quiz" } }], reply: { text: "Reply of " + entry.id, thinking: "", tools: [] }, raw: [[entry.at + 400, "data: x\n"]] });
	const fetch = (async (input: string, init?: RequestInit) => {
		const path = String(input).replace("/api/hosted/debug/", "");
		if (init?.method && init.method !== "GET") sent.push({ path, body: JSON.parse(String(init.body)) });
		if (path.startsWith("calls") && !path.includes("/")) return Response.json({ calls, turns: [{ id: "t", chatId: "chat_1", at: at + 4900, input: "text", endAt: at + 6500, stop: "stop", tools: [{ id: "x", name: "quiz", at: at + 6420, ms: 50, error: "Bad shape" }] }], title: "Lesson", chats: {} });
		if (path === "models") return Response.json({ models: ["lab/luna", "lab/hy4"] });
		if (path.endsWith("/replay")) { calls.unshift(call("three", 9000, { replayOf: "two", model: "lab/hy4" })); return Response.json({ id: "three" }, { status: 202 }); }
		if (path === "sessions/chat_1/transcript") return init?.method === "PUT" && sent.at(-1)!.body.revision !== "r1" ? Response.json({ error: "The session changed" }, { status: 409 }) : Response.json(transcript);
		return Response.json(detail(calls.find(entry => path === "calls/" + entry.id)!));
	}) as typeof globalThis.fetch;
	return { fetch, sent };
}
async function open() {
	const { fetch, sent } = server();
	const page = await mountPluginChrome({ activate() {} } as never, <DebugPage chatId="chat_1" />, { pathname: "/debug/chat_1", fetch });
	await settle();
	const text = () => page.document.body.textContent!;
	const button = (name: string | RegExp) => {
		const found = [...page.document.querySelectorAll("button")].find(entry => typeof name === "string" ? (entry.getAttribute("aria-label") ?? entry.textContent!.trim()) === name : name.test(entry.textContent!));
		assert.ok(found, String(name)); return found as HTMLButtonElement;
	};
	return { page, sent, text, press: async (name: string | RegExp) => { await page.click(button(name)); await settle(); }, button };
}

test("a call shows its figures, warnings, turn and parts, and its difference from the one before", async () => {
	const { page, text, press } = await open();
	try {
		assert.equal(page.document.querySelectorAll("[data-call]").length, 2);
		assert.match(text(), /1 warning/);
		assert.match(text(), /Most of the prompt was not reused\..*The system prompt differs/);
		assert.match(text(), /First token400 ms/);
		assert.match(text(), /The whole turn.*quiz.*Bad shape/);
		await press("Show the difference");
		assert.match(text(), /The system prompt differs/);
		assert.deepEqual([...page.document.querySelectorAll(".dbg-diff [data-kind]")].map(line => line.textContent), ["− Be kind.", "+ Be brief.", "  Ask."]);
		assert.match(text(), /The messages both calls have are the same\./);
		assert.match(text(), /The tools are the same\./);
		await press("Stop comparing");
		await press(/^Messages/);
		assert.match(text(), /2\. StudentHello there/);
		await press("Headers");
		assert.match(text(), /"authorization": "\[hidden\]"/);
		await press("Raw stream");
		assert.match(text(), /400 ms {2}data: x/);
	} finally { await page.close(); }
});

test("a repeat sends only what was chosen, and opens beside the original", async () => {
	const { page, sent, text, press } = await open();
	try {
		await press("Run again with changes");
		await press("Run");
		// An untouched prompt is not sent, so the repeat is the same request.
		assert.deepEqual(sent, [{ path: "calls/two/replay", body: { model: "lab/luna", effort: "low" } }]);
		assert.match(text(), /Reply of two.*Reply of three/);
	} finally { await page.close(); }
});

test("editing and rewinding send the kept messages, and changes wait for Save", async () => {
	const { page, sent, text, press, button } = await open();
	try {
		await press("Transcript");
		assert.equal(button("Save for later turns").disabled, true);
		await press("Edit message 2");
		const area = page.document.querySelector("textarea")!;
		await act(async () => { const props = Object.entries(area).find(([name]) => name.startsWith("__reactProps"))![1] as any; props.onChange({ target: { value: "Better" } }); });
		await press("Done");
		await press("Rewind to after message 3");
		assert.match(text(), /1 edited message, 1 removed message, not saved yet/);
		assert.match(text(), /the tutor starts writing as soon as you open the session/);
		assert.equal(sent.length, 0);
		await press("Save for later turns");
		assert.deepEqual(sent, [{ path: "sessions/chat_1/transcript", body: { revision: "r1", messages: [{ id: "u1" }, { id: "a1", message: { id: "a1", role: "assistant", content: [{ type: "text", text: "Better" }] } }, { id: "u2" }] } }]);
		assert.match(text(), /Saved\. The tutor sees this from the next turn\./);
	} finally { await page.close(); }
});

test("the link is there only for a page the server marked", async () => {
	for (const on of [true, false]) {
		const page = await mountPluginChrome({ activate() {} } as never, <DebugLink />, { pathname: "/chat/chat_1", prepareDom: dom => { if (on) dom.document.body.setAttribute("data-debug", "true"); } });
		try { assert.equal(page.document.querySelector("[data-testid='debug-link']")?.getAttribute("href"), on ? "/debug/chat_1" : undefined); }
		finally { await page.close(); }
	}
});

test("lines are aligned, and message text is found in both the app's and the provider's format", () => {
	assert.deepEqual(lineDiff("a\nb\nc\nd", "a\nx\nc\nd\ne").map(({ kind, text }) => kind[0] + text), ["sa", "rb", "ax", "sc", "sd", "ae"]);
	assert.deepEqual(lineDiff("same", "same"), [{ kind: "same", text: "same" }]);
	assert.equal(messageText({ role: "assistant", content: null, tool_calls: [{ function: { name: "quiz", arguments: "{}" } }] }), "quiz {}");
	assert.equal(messageText({ role: "assistant", content: [{ type: "text", text: "Hi" }, { type: "toolCall", name: "quiz", arguments: { a: 1 } }] }), 'Hi\n\nquiz {"a":1}');
});
