import React, { act } from "react";
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import type { LhMessage, QuestionAnswerData } from "../src/core/index.ts";
import type { FeedbackState } from "../components/hosted/feedback.ts";

Object.assign(globalThis, { React });
Object.assign(process.env, { LH_HOSTED: "1", LH_UUAIS_UI: "1" });
const { FeedbackProvider, ItemFeedback, SessionFeedback } = await import("../components/hosted/feedback-ui.tsx");
const { feedbackTranscript } = await import("../components/hosted/feedback-transcript.ts");
const { projectView, newUserMessage, newAnswerResult } = await import("../src/core/index.ts");
const { AnsweredCard } = await import("../components/answered-card.tsx");
const { Chat } = await import("../components/chat.tsx");
const { ServerEventsProvider } = await import("../components/server-events.tsx");
const { InteractionLayersProvider } = await import("../components/interaction-layers.tsx");
const { PluginsProvider } = await import("../components/plugins.tsx");
const { AppRouterContext } = await import("next/dist/shared/lib/app-router-context.shared-runtime.js");
const { PathnameContext } = await import("next/dist/shared/lib/hooks-client-context.shared-runtime.js");

const assistant = (id: string, ...content: unknown[]) => ({ id, role: "assistant", content, stopReason: "stop" } as LhMessage);
const text = (value: string) => ({ type: "text", text: value });
const quiz = (nodeId: string) => ({ type: "toolCall", id: "same", name: "quiz", arguments: { nodeId, question: "Which?" } });
const answer: QuestionAnswerData = { kind: "quiz", questionText: "Which?", explanation: "Because.", answers: [],
	dontKnow: false, correct: true, answeredAt: "now" };
const result = (id: string) => ({ ...newAnswerResult("same", "quiz", { ...answer }), id });
const tree = { version: 1, nodes: ["a", "b"].map(id => ({ id, title: id })), edges: [] };

function renderChat(messages: LhMessage[]) {
	const router = { bfcacheId: "test", back() {}, forward() {}, refresh() {}, hmrRefresh() {}, push() {}, replace() {}, async prefetch() {} };
	return parseHTML(renderToStaticMarkup(<AppRouterContext.Provider value={router}><PathnameContext.Provider value="/chat/test">
		<ServerEventsProvider><PluginsProvider><InteractionLayersProvider>
			<Chat chatId="test" title="Calculus" kind="teach" initialConfigured initialMessages={messages} />
		</InteractionLayersProvider></PluginsProvider></ServerEventsProvider>
	</PathnameContext.Provider></AppRouterContext.Provider>)).document;
}

test("one line follows the last tutor prose per turn, apart from the independently rated quiz", () => {
	const messages = [newUserMessage("Why?"), assistant("first", text("A")), assistant("last", text("B"), text("C"), quiz("a")),
		result("answer-a"), assistant("reaction", text("D")), newUserMessage("More"), assistant("c_live", text("Still streaming"))];
	const doc = renderChat(messages);
	const lines = [...doc.querySelectorAll(".study-turn-feedback")];
	assert.equal(lines.length, 3);
	assert.equal(doc.querySelectorAll('[data-testid="transcript-prose-rule"]').length, 0, "the Helpful? hairline already separates the prose");
	assert.deepEqual(lines.map(line => line.previousElementSibling?.querySelector(".lh-source-passage")?.textContent), ["C", "D", "Still streaming"]);
	assert.deepEqual(lines.map(line => line.textContent), ["Helpful?", "Helpful?", ""]);
	assert.equal(lines[2]?.getAttribute("aria-hidden"), "true");
	assert.equal(doc.querySelectorAll('[data-testid="answered-card"] .study-quiz-feedback').length, 1);
	assert.ok(doc.querySelector('.study-quiz-feedback [data-testid="tucked-explanation"]'));
	assert.equal(doc.querySelectorAll('[data-testid="dock-spacer"]').length, 1);
});

test("saved turns exclude side usage, repeated call ids retain distinct answer ids, and pauses require a resolved advance", () => {
	const messages = [assistant("one", text("A")), assistant("wake", text("B"), quiz("a")), result("first"),
		assistant("next", quiz("b"))];
	const inspect = () => feedbackTranscript(messages, projectView(messages), [{ messageId: "wake" }, { messageId: "side" }], tree);
	assert.equal(inspect().tutorTurns, 3);
	assert.equal(inspect().ends.size, 2);
	assert.equal(inspect().pauseId, null);
	messages.push(result("second"), assistant("done", text("Done")));
	assert.deepEqual([...inspect().answers.values()], ["first", "second"]);
	assert.equal(inspect().pauseId, "second");
	messages.push(assistant("again", quiz("b")), result("third"));
	assert.equal(inspect().pauseId, null);
	messages.push({ ...result("concluded"), toolName: "conclude" });
	assert.equal(inspect().pauseId, "concluded");
	messages.push(newUserMessage("Next"));
	assert.equal(inspect().pauseId, null);
});

test("only answered, graded quizzes and probes have a Good question? footer", () => {
	for (const [tool, kind, expected] of [["quiz", "quiz", true], ["probe", "quiz", true],
		["recall", "explain", false], ["explain", "explain", false], ["ask_user_question", "ask", false]] as const) {
		const markup = renderToStaticMarkup(<FeedbackProvider chatId="test">
			<AnsweredCard answer={{ ...answer, kind }} toolName={tool} feedbackId="result" />
		</FeedbackProvider>);
		assert.equal(markup.includes("Good question?"), expected);
	}
	for (const change of [{ dismissed: true }, { correct: undefined }]) {
		const markup = renderToStaticMarkup(<FeedbackProvider chatId="test">
			<AnsweredCard answer={{ ...answer, ...change }} toolName="quiz" feedbackId="result" />
		</FeedbackProvider>);
		assert.doesNotMatch(markup, /Good question\?/);
	}
});

async function mount(t: TestContext, node: React.ReactNode, state: FeedbackState = { items: [] }, win: boolean | Promise<boolean> = true) {
	const { window, document } = parseHTML("<html><body><main></main></body></html>");
	Object.assign(globalThis, { window, document, HTMLElement: window.HTMLElement, Element: window.Element, IS_REACT_ACT_ENVIRONMENT: true });
	const { createRoot } = await import("react-dom/client");
	const root = createRoot(document.querySelector("main")!);
	const writes: unknown[] = [];
	let claims = 0;
	t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
		if (url.endsWith("feedback-prompt")) {
			claims++;
			return Response.json({ claimed: await win });
		}
		if (init.body) writes.push(JSON.parse(String(init.body)));
		return Response.json(state);
	});
	const render = async (content: React.ReactNode) => act(async () => {
		root.render(<React.StrictMode><FeedbackProvider chatId="test">{content}</FeedbackProvider></React.StrictMode>);
	});
	await render(node);
	t.after(async () => { await act(async () => root.unmount()); });
	const click = async (selector: string) => act(async () => {
		const button = document.querySelector<HTMLElement>(selector);
		assert.ok(button, selector);
		button.click();
	});
	return { document, writes, click, render, claims: () => claims };
}

test("restored thumb clears, switches, and saves optional reason toggles in order with a resetting timeout", async t => {
	const { document, writes, click } = await mount(t, <ItemFeedback target="message" item="m" />,
		{ items: [{ target: "message", item: "m", value: "up", reasons: [] }] });
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const up = '[aria-label="Helpful"]', down = '[aria-label="Not helpful"]';
	assert.equal(document.querySelector(up)?.getAttribute("aria-pressed"), "true");
	await click(up);
	assert.equal(document.querySelector(up)?.getAttribute("aria-pressed"), "false");
	await click(down);
	assert.equal(document.querySelector(down)?.getAttribute("aria-pressed"), "true");
	assert.deepEqual([...document.querySelectorAll('[aria-live="polite"] .study-reasons button')].map(b => b.textContent),
		["Used terms I didn't know", "Too fast", "Too slow or easy", "Wrong or unclear answer key", "Off topic", "Other"]);
	await click(".study-reasons button");
	await act(async () => t.mock.timers.tick(2000));
	await click(".study-reasons button:nth-child(4)");
	await click(".study-reasons button");
	assert.equal(document.querySelector(".study-reasons button")?.getAttribute("aria-pressed"), "false");
	await act(async () => t.mock.timers.tick(2599));
	assert.match(document.body.textContent!, /Thanks, noted\./);
	await act(async () => t.mock.timers.tick(1));
	assert.equal(document.querySelector(".study-reasons"), null);
	assert.deepEqual(writes, ["cleared", "down", "down", "down", "down"].map((value, i) => ({ target: "message", item: "m", value,
		reasons: [[], [], ["unknown_terms"], ["unknown_terms", "answer_key"], ["answer_key"]][i] })));
	await click(up);
	assert.equal(document.querySelector(down)?.getAttribute("aria-pressed"), "false");
});

const session = (changes = {}) => <SessionFeedback tutorTurns={8} busy={false} questionOpen={false} pauseId="pause" {...changes} />;

test("the winning tab only asks at a settled pause and hides the card during any question", async t => {
	const { document, render, claims, click, writes } = await mount(t, session({ tutorTurns: 7 }));
	for (const gate of [{ busy: true }, { questionOpen: true }, { pauseId: null }]) await render(session(gate));
	assert.equal(claims(), 0);
	await render(session());
	assert.equal(claims(), 1);
	assert.match(document.body.textContent!, /Was this session helpful\?One tap\. It helps us improve the tutor\./);
	assert.match(document.body.textContent!, /Not reallyVery/);
	assert.deepEqual([...document.querySelectorAll(".study-scale button")].map(b => b.textContent), ["1", "2", "3", "4", "5"]);
	await render(session({ questionOpen: true }));
	assert.equal(document.querySelector("section"), null);
	await render(session());
	assert.equal(claims(), 1);
	t.mock.timers.enable({ apis: ["setTimeout"] });
	await click(".study-scale button:nth-child(2)");
	assert.equal(document.querySelector(".study-scale button:nth-child(2)")?.getAttribute("aria-pressed"), "true");
	await click(".study-reasons button:nth-child(5)");
	await act(async () => t.mock.timers.tick(2600));
	assert.equal(document.querySelector("section"), null);
	assert.equal(document.querySelector('[role="status"]')?.textContent, "Thanks, noted.");
	assert.deepEqual(writes.at(-1), { target: "session", chatId: "test", value: 2, reasons: ["off_topic"] });
});

test("a high score collapses to a receipt without chips", async t => {
	const { document, click, writes } = await mount(t, session());
	await click(".study-scale button:last-child");
	assert.equal(document.body.textContent, "Thanks, noted.");
	assert.deepEqual(writes, [{ target: "session", chatId: "test", value: 5, reasons: [] }]);
});

test("dismissal removes the prompt and does not ask again", async t => {
	const { document, render, click, claims, writes } = await mount(t, session());
	await click('[aria-label="Dismiss"]');
	await render(session({ pauseId: "later" }));
	assert.equal(document.body.textContent, "");
	assert.equal(claims(), 1);
	assert.deepEqual(writes, [{ target: "session", chatId: "test", value: "dismissed", reasons: [] }]);
});

test("a refused claim never renders the closing card", async t => {
	const { document, claims } = await mount(t, session(), { items: [] }, false);
	assert.equal(claims(), 1);
	assert.equal(document.body.textContent, "");
});


test("a claim resolving under an open question stays hidden until the question closes", async t => {
	let grant!: (value: boolean) => void;
	const pending = new Promise<boolean>(resolve => { grant = resolve; });
	const { document, render, claims } = await mount(t, session(), { items: [] }, pending);
	assert.equal(claims(), 1);
	await render(session({ questionOpen: true }));
	await act(async () => { grant(true); });
	assert.equal(document.body.textContent, "");
	await render(session());
	assert.ok(document.querySelector(".study-closing"));
	assert.equal(claims(), 1);
});

test("saved vetoes prevent even attempting a prompt claim", async t => {
	const { document, claims } = await mount(t, session(), { items: [], sittingClaimed: true });
	assert.equal(claims(), 0);
	assert.equal(document.body.textContent, "");
});

test("a quiz downvote uses its saved result id and the optional chips time out without a selection", async t => {
	const { document, click, writes } = await mount(t, <AnsweredCard answer={answer} toolName="probe" feedbackId="result-id" />);
	t.mock.timers.enable({ apis: ["setTimeout"] });
	await click('.study-quiz-feedback [aria-label="Not helpful"]');
	assert.equal(document.querySelectorAll(".study-reasons button").length, 6);
	await act(async () => t.mock.timers.tick(2600));
	assert.equal(document.querySelector(".study-reasons"), null);
	assert.deepEqual(writes, [{ target: "quiz", item: "result-id", value: "down", reasons: [] }]);
});
