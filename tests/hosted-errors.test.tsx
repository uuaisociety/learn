import React from "react";
import { test } from "node:test";
import assert from "node:assert/strict";
import { renderWithInteractionLayers as render } from "./interaction-layer-render.tsx";
import { SessionModel } from "../components/session-core.ts";
import { hostedError } from "../lib/hosted-errors.ts";
import { accessTarget, installAccessGuard, registerDraft } from "../components/hosted/session-access.ts";
import { SafetyNotice } from "../components/hosted/safety-notice.tsx";
import { StatsBar } from "../components/stats-bar.tsx";
import { newUserMessage, type LhMessage } from "../src/core/native-messages.ts";
import { endsInFailedTurn } from "../src/core/input-events.ts";
import { recoverInterrupted } from "../src/hosted/interrupted.ts";

Object.assign(globalThis, { React });
process.env.LH_HOSTED = "1";

test("unknown errors never render arbitrary server or stack text, desktop retains its original message", () => {
	const initialError = 'HTTP 418 {"error":"secret"}\n at Object.run(index.js:2:7)';
	const model = new SessionModel({ chatId: "test", initialMessages: [], initialError });
	assert.equal(model.getState().error?.message, "Something went wrong. Try again in a moment.");
	delete process.env.LH_HOSTED;
	try { assert.equal(model.getState().error?.message, initialError); }
	finally { process.env.LH_HOSTED = "1"; }
});

function providerFailure(raw: string) {
	const messages: LhMessage[] = [newUserMessage("Why?")];
	recoverInterrupted(messages, "previous");
	const last = messages.at(-1)!;
	if (last.role !== "assistant") throw new Error("Missing failed assistant");
	last.errorMessage = raw;
	const model = new SessionModel({ chatId: "test", initialMessages: messages });
	const state = model.getState();
	assert.ok(endsInFailedTurn(state.nativeMessages));
	return state.error;
}

test("Pi quota failures suppress Retry and show the reset day only when supplied", () => {
	assert.deepEqual(providerFailure('429: {"message":"allowance used","code":"uuais_quota"}'), {
		message: "You've used this week's AI allowance. It resets next week.", retryable: false,
	});
	assert.match(hostedError('{"error":{"code":"uuais_quota","resetAt":"2026-12-28T00:00:00Z"}}').message, /on Monday\.$/);
});

test("the pause code works independently of wording and older servers retain the text fallback", async () => {
	for (const error of [{ code: "uuais_paused", message: "Changed wording" }, "The selected model is unavailable."]) {
		const model = new SessionModel({ chatId: "test", initialMessages: [],
			fetch: async () => Response.json({ error }, { status: 503 }) });
		await model.send({ type: "text", text: "Why?" }, () => {});
		assert.deepEqual(model.getState().error, { message: "The tutor is paused right now. Try again later.", retryable: false });
	}
});

test("key setup can be retried", () => {
	assert.deepEqual(providerFailure('503: {"message":"no AI key available yet","code":"uuais_key_unavailable"}'),
		{ message: "Getting your tutor ready… try again in a moment.", retryable: true });
});

test("gateway fallback exhausted, provider 5xx and socket failure keep Retry", () => {
	for (const text of ['502: {"code":"uuais_upstream_unreachable"}', '503: {"code":503,"message":"mock"}',
		"terminated: other side closed (UND_ERR_SOCKET)", "Provider returned error (mock)"]) {
		assert.deepEqual(providerFailure(text), { message: "The AI service isn't responding. Try again in a moment.", retryable: true });
	}
});

test("storage and app restart envelopes are recognised", () => {
	assert.match(hostedError('{"error":{"code":"uuais_storage","message":"SQLITE_FULL"}}').message, /couldn't save/);
	assert.match(hostedError('{"error":"app_unavailable"}').message, /restarting/);
});

const current = new URL("https://learn.uuais.com/chat/abc?view=1");
test("unlock and sign-in preserve the return path and ignore foreign locations", () => {
	assert.equal(accessTarget(423, "/gw/unlock?device=1", current), "/gw/unlock?device=1&next=%2Fchat%2Fabc%3Fview%3D1");
	assert.equal(accessTarget(423, "https://example.com/gw/unlock", current), "/gw/unlock?next=%2Fchat%2Fabc%3Fview%3D1");
	assert.equal(accessTarget(401, null, current), "/gw/signin?next=%2Fchat%2Fabc%3Fview%3D1");
	assert.equal(accessTarget(500, null, current), undefined);
});

test("a failed API fetch saves a draft before leaving and restores it once for the same student", async () => {
	const storage = new Map<string, string>();
	let target: string | undefined;
	const location = { href: current.href, pathname: current.pathname, search: current.search, origin: current.origin,
		replace: (value: string) => { assert.equal(storage.size, 1); target = value; } };
	const window = Object.assign(new EventTarget(), { location, fetch: async (url: string, init?: RequestInit) => {
		const headers = new Headers(init?.headers);
		assert.equal(headers.get("x-lh-page-scope"), url.startsWith("/") ? "alice" : null);
		if (url.startsWith("/")) assert.equal(headers.get("content-type"), "application/json");
		return new Response("", { status: 423, headers: { "x-uuais-unlock-url": "/gw/unlock?device=1" } });
	} });
	const document = { body: { dataset: { draftScope: "alice" } }, baseURI: current.href };
	Object.assign(globalThis, { window, document, location, sessionStorage: {
		setItem: storage.set.bind(storage), getItem: storage.get.bind(storage), removeItem: storage.delete.bind(storage),
	} });
	try {
		installAccessGuard();
		const off = registerDraft(() => "my question", assert.fail);
		await window.fetch("https://example.com/api/models");
		assert.equal(target, undefined);
		await window.fetch("/api/settings", { headers: { "content-type": "application/json" } });
		assert.equal(target, "/gw/unlock?device=1&next=%2Fchat%2Fabc%3Fview%3D1");
		off?.();
		document.body.dataset.draftScope = "bob";
		registerDraft(() => "", assert.fail)?.();
		document.body.dataset.draftScope = "alice";
		let value = "";
		registerDraft(() => "", restored => { value = restored; })?.();
		assert.equal(value, "my question");
		assert.equal(storage.size, 0);
	} finally {
		for (const name of ["window", "document", "location", "sessionStorage"]) Reflect.deleteProperty(globalThis, name);
	}
});

test("support, terms and rate notices render plain non-modal guidance", () => {
	const card = render(<SafetyNotice action="support_card" />);
	for (const value of ["Studenthälsan", "Självmordslinjen", "tel:112", "tel:90101"]) assert.ok(card.includes(value));
	assert.doesNotMatch(card, /dialog|button/);
	assert.match(render(<SafetyNotice action="remind_terms" />), /permission/);
	assert.match(render(<SafetyNotice action="rate_limit" />), /wait a minute/);
});

test("hosted session omits the entire stats row below the dock", () => {
	const html = render(<StatsBar chatId="fixture" turns={[]} contextTokens={1000} dictationSlot={<button>Dictate</button>} />);
	assert.doesNotMatch(html, /stats-context|stats-summary|stats-bar|1k/);
	assert.doesNotMatch(html, /Dictate|stats-cost|\$0\.0000/);
});

test("the gateway's 423 unlock URL returns to the open lesson including its query and anchor", () => {
	const lesson = new URL("/chat/abc?view=1#answer", current);
	const unlock = new URL(accessTarget(423, "/gw/unlock", lesson)!, lesson);
	assert.equal(unlock.pathname, "/gw/unlock");
	assert.equal(new URL(unlock.searchParams.get("next")!, unlock).href, lesson.href);
});

test("hosted activity details hide the model even with an older feed, and desktop keeps it", async () => {
	const { ActivitySection } = await import("../components/activity-dock.tsx");
	const { mountPluginChrome } = await import("./helpers/plugin-chrome.tsx");
	const feed = { extractions: [], jobs: [{
		id: "job", chatId: "chat", title: "Test", kind: "research" as const, activity: "Working", toolCallId: "tool",
		status: "running" as const, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), contextLimit: null,
		usage: { model: "uuais:test/tutor", steps: 1, inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0 },
	}] };
	const fixture = await mountPluginChrome({ activate() {} }, <ActivitySection feed={feed} />);
	try {
		await fixture.click(fixture.document.querySelector<HTMLElement>('[data-testid="activity-blob-job"] button[aria-expanded]')!);
		const details = () => fixture.document.querySelector('[data-testid="activity-blob-detail"]')!.textContent!;
		assert.match(details(), /Steps/);
		assert.doesNotMatch(details(), /Model|test\/tutor/);
		delete process.env.LH_HOSTED;
		await fixture.render(<ActivitySection feed={feed} />);
		assert.match(details(), /test\/tutor/);
	} finally {
		process.env.LH_HOSTED = "1";
		await fixture.close();
	}
});
