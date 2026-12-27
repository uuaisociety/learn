/** What a student writes in an answer box survives a stale session and a lost connection. */
import React, { act } from "react";
Object.assign(globalThis, { React });
import assert from "node:assert/strict";
import { test } from "node:test";
import type { LhMessage } from "../src/core/native-messages.ts";
process.env.LH_HOSTED = "1"; // before any component is loaded
const { mountPluginChrome } = await import("./helpers/plugin-chrome.tsx");
const { Chat } = await import("../components/chat.tsx");
const { newAnswerResult } = await import("../src/core/native-messages.ts");

const says = (id: string, content: object[]) => ({ id, role: "assistant", api: "openai-completions", provider: "fixture", model: "fixture", timestamp: 1, stopReason: "toolUse", content,
	usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } }) as unknown as LhMessage;
const quiz = says("question", [{ type: "toolCall", id: "q1", name: "quiz", arguments: { type: "predict", question: "Choose the result",
	options: [{ label: "One", value: "one" }, { label: "Two", value: "two" }], correctAnswer: "one", explanation: "Because" } }]);
const problem = [says("posed", [{ type: "toolCall", id: "p1", name: "problem", arguments: { statement: "Compute it", mode: "solve" } }]),
	{ id: "posed-result", role: "toolResult", toolCallId: "p1", toolName: "problem", isError: false, timestamp: 1, content: [{ type: "text", text: "Problem posed" }], details: null } as unknown as LhMessage];

type Post = { input: { type: string; toolCallId?: string; text?: string; answer?: { thinking?: string } } };
async function lesson(messages: LhMessage[], answer: (post: Post, n: number) => Response | Promise<Response>, run: (page: {
	document: Document; posts: Post[]; stored: Map<string, string>; box: () => HTMLElement; type: (text: string) => Promise<void>; pick: () => Promise<void>;
	submit: () => Promise<void>; leave: () => Promise<void>; reopen: (messages?: LhMessage[]) => Promise<void>; settle: (ms?: number) => Promise<void>; online: { value: boolean };
}) => Promise<void>, kind?: "practice") {
	const posts: Post[] = [], stored = new Map<string, string>(), online = { value: true };
	let record = messages;
	const observers = ["ResizeObserver", "IntersectionObserver"].map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
	for (const [name] of observers) Object.assign(globalThis, { [name]: class { observe() {} unobserve() {} disconnect() {} } });
	const view = () => <Chat chatId="one" title="Lesson" initialMessages={record} {...(kind && { kind })} />;
	const memory = (values: Map<string, string>) => ({ getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } });
	const fixture = await mountPluginChrome({ activate() {} }, view(), {
		pathname: "/chat/one", prepareDom(dom) {
			dom.document.body.dataset.draftScope = "alice";
			const prototype = dom.window.HTMLElement.prototype, url = new URL("http://fixture/chat/one");
			Object.defineProperty(dom.window, "location", { configurable: true, value: url });
			Object.defineProperty(dom.window, "localStorage", { configurable: true, value: memory(new Map()) });
			Object.defineProperty(prototype, "getAnimations", { configurable: true, value: () => [] });
			Object.defineProperty(prototype, "offsetWidth", { configurable: true, get() { return 800; } });
			const saved = ["location", "sessionStorage"].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
			Object.defineProperty(globalThis, "location", { configurable: true, value: url });
			Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: memory(stored) });
			return () => { for (const [key, was] of saved) if (was) Object.defineProperty(globalThis, key, was); else Reflect.deleteProperty(globalThis, key); };
		},
		fetch: (async (input: string, init?: RequestInit) => {
			const url = String(input);
			if (url === "/api/chat") { const post = JSON.parse(String(init!.body)) as Post; posts.push(post); return answer(post, posts.length); }
			if (!online.value) throw new TypeError("Failed to fetch");
			if (url === "/api/models") return Response.json({ providers: [], models: [], slots: {} });
			if (url === "/api/chats/one") return Response.json({ id: "one", messages: record, turnInFlight: false });
			if (url.includes("side-chats")) return Response.json({ threads: [] });
			if (url.startsWith("/api/jobs")) return Response.json({ jobs: [], turnInFlight: false });
			return Response.json({});
		}) as typeof fetch,
	});
	const { document } = fixture;
	const settle = async (ms = 20) => { await act(async () => { await new Promise(resolve => setTimeout(resolve, ms)); }); };
	const box = () => document.querySelector<HTMLElement>("[data-file-path-input]")!;
	try {
		await settle();
		await run({ document: document as unknown as Document, posts, stored, box, settle, online,
			type: async text => { await act(async () => { box().textContent = text; box().dispatchEvent(new window.Event("input", { bubbles: true })); }); },
			pick: () => fixture.click(document.querySelector<HTMLElement>('[role="radio"]')!),
			submit: async () => {
				const form = document.querySelector("form");
				if (form) await act(async () => { form.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })); });
				else await fixture.click([...document.querySelectorAll<HTMLButtonElement>("button")].find(button => /^Send|^Submit/.test(button.textContent!.trim()))!);
				await settle(60);
			},
			leave: async () => { await act(async () => { window.dispatchEvent(new window.Event("uuais:leaving")); }); },
			reopen: async (now = record) => { record = now; await fixture.render(null); await fixture.render(view()); await settle(); },
		});
	} finally {
		await fixture.close();
		for (const [name, was] of observers) if (was) Object.defineProperty(globalThis, name, was); else Reflect.deleteProperty(globalThis, name);
	}
}
const accepted = () => Response.json({ ok: true }, { status: 202 });
const locked = () => Response.json({ error: "locked" }, { status: 423 });
const forever = () => new Promise<Response>(() => {});

test("an answer sent on a locked session is kept, and sent once when the lesson is back", () => lesson([quiz], (_post, n) => n === 1 ? forever() : accepted(), async page => {
	await page.pick();
	await page.type("because of the sign");
	await page.submit();
	assert.equal(page.posts.length, 1);
	await page.leave(); // the unlock page
	assert.equal(page.stored.size, 1);
	assert.ok([...page.stored.keys()][0]!.startsWith("uuais:draft:alice:"));
	await page.reopen();
	assert.equal(page.posts.length, 2);
	assert.deepEqual(page.posts[1]!.input.answer, page.posts[0]!.input.answer);
	assert.equal(page.posts[1]!.input.answer!.thinking, "because of the sign");
	assert.equal(page.stored.size, 0);
}));

test("a session that keeps locking gives the text back instead of going round", () => lesson([quiz], forever, async page => {
	await page.pick();
	await page.type("because of the sign");
	await page.submit();
	for (const posts of [2, 3, 3]) {
		await page.leave();
		await page.reopen();
		assert.equal(page.posts.length, posts);
	}
	assert.equal(page.box().textContent, "because of the sign");
	assert.ok(page.document.querySelector('[role="radio"][aria-checked="true"]'));
}));

test("what was only typed comes back and is not sent, and an answered question is left alone", () => lesson([quiz], locked, async page => {
	await page.pick();
	await page.type("half a thou");
	await page.leave();
	await page.reopen();
	assert.equal(page.box().textContent, "half a thou");
	assert.ok(page.document.querySelector('[role="radio"][aria-checked="true"]'));
	assert.equal(page.posts.length, 0);
	await page.submit();
	assert.equal(page.posts.length, 1);
	await page.leave();
	await page.reopen([quiz, newAnswerResult("q1", "quiz", page.posts[0]!.input.answer as never)]);
	assert.deepEqual(page.posts.map(post => post.input.type), ["answer", "continue"]); // the lesson goes on by itself
}));

test("without a connection the answer waits in the box and goes when the server is back", () => lesson([quiz], (_post, n) => { if (n === 1) throw new TypeError("Failed to fetch"); return accepted(); }, async page => {
	page.online.value = false;
	await page.pick();
	await page.type("because of the sign");
	await page.submit();
	assert.match(page.document.body.textContent!, /Your answer is kept and will be sent when the connection is back/);
	assert.equal(page.box().textContent, "because of the sign");
	await act(async () => { window.dispatchEvent(new window.Event("online")); });
	await page.settle();
	assert.equal(page.posts.length, 1);
	page.online.value = true;
	await page.settle(3500);
	assert.equal(page.posts.length, 2);
	assert.deepEqual(page.posts[1]!.input.answer, page.posts[0]!.input.answer);
}));

test("an answer being changed is not sent for the student", () => lesson([quiz], () => new Response("<html>", { status: 502 }), async page => {
	page.online.value = false;
	await page.pick();
	await page.type("because of the sign");
	await page.submit();
	await page.type("because of the sign, no wait");
	assert.doesNotMatch(page.document.body.textContent!, /will be sent when/);
	page.online.value = true;
	await page.settle(2300);
	assert.equal(page.posts.length, 1);
	assert.equal(page.box().textContent, "because of the sign, no wait");
}));

test("the practice box keeps its text too, and sends what was on its way", () => lesson(problem, forever, async page => {
	await page.type("first I");
	await page.leave();
	await page.reopen();
	assert.equal(page.box().textContent, "first I");
	assert.equal(page.posts.length, 0);
	await page.type("first I factor it");
	await page.submit();
	assert.equal(page.posts.length, 1);
	await page.leave();
	await page.reopen();
	assert.equal(page.posts.length, 2);
	assert.equal(page.posts[1]!.input.text, "first I factor it");
}, "practice"));
