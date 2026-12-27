import React, { act } from "react";
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import type { LhMessage, QuestionAnswerData } from "../src/core/index.ts";
import type { FeedbackState } from "../components/hosted/feedback.ts";

Object.assign(globalThis, { React });
Object.assign(process.env, { LH_HOSTED: "1", LH_UUAIS_UI: "1" });
const { FeedbackProvider, ItemFeedback, LessonCheck, useLessonCheck } = await import("../components/hosted/feedback-ui.tsx");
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

test("saved turns exclude side usage, and repeated call ids retain distinct answer ids", () => {
	const messages = [assistant("one", text("A")), assistant("wake", text("B"), quiz("a")), result("first"),
		assistant("next", text("C"), quiz("b")), result("second"), assistant("done", text("Done"))];
	const seen = feedbackTranscript(messages, projectView(messages), [{ messageId: "wake" }, { messageId: "side" }]);
	assert.equal(seen.ends.size, 4);
	assert.deepEqual([...seen.answers.values()], ["first", "second"]);
	assert.equal(seen.answered, 2);
});

test("only answered quizzes, probes and typed written questions have a Good question? footer", () => {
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
	for (const [format, expected] of [["code", true], ["debate", false]] as const) { // an open debate waits
		const markup = renderToStaticMarkup(<FeedbackProvider chatId="test">
			<AnsweredCard answer={{ ...answer, kind: "explain", correct: undefined, format }} toolName="explain" feedbackId="result"
				input={{ type: "check", nodeId: "n", question: "Q", details: "", correctAnswer: "K", format }} />
		</FeedbackProvider>);
		assert.equal(markup.includes("Good question?"), expected);
	}
});

async function mount(t: TestContext, node: React.ReactNode, state: FeedbackState = { items: [] }, fail = false) {
	const { window, document } = parseHTML("<html><body><main></main></body></html>");
	Object.assign(globalThis, { window, document, HTMLElement: window.HTMLElement, Element: window.Element, IS_REACT_ACT_ENVIRONMENT: true });
	const { createRoot } = await import("react-dom/client");
	const root = createRoot(document.querySelector("main")!);
	const writes: unknown[] = [];
	t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
		if (init.body) {
			const body = JSON.parse(String(init.body));
			writes.push(body);
			if (fail) return new Response(null, { status: 503 });
			if (body.target === "lesson") return Response.json({ ...state, lessonAt: 5 });
		}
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
	return { document, writes, click, render };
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

function Gate({ answered }: { answered: number }) {
	return useLessonCheck(answered) ? <LessonCheck answered={answered} /> : <p>Next question</p>;
}

test("the fifth answer asks for a thumb first, and only a thumb opens the next question", async t => {
	const { document, render, click, writes } = await mount(t, <Gate answered={4} />);
	assert.equal(document.body.textContent, "Next question");
	await render(<Gate answered={5} />);
	assert.match(document.body.textContent!, /How are the last few questions going\?/);
	const next = () => document.querySelector<HTMLButtonElement>(".study-check-end button")!;
	const share = document.querySelector<HTMLInputElement>(".study-check-share input")!;
	assert.equal(next().disabled, true);
	assert.equal(share.checked, false, "the excerpt is off until the student ticks it");
	await click(".study-check-thumbs button:last-child");
	assert.equal(document.querySelector(".study-check-thumbs button:last-child")!.getAttribute("aria-pressed"), "true");
	assert.equal(next().disabled, false);
	assert.deepEqual(writes, [], "nothing is sent before Continue");
	await click(".study-check-end button");
	assert.deepEqual(writes, [{ target: "lesson", value: "down", excerpt: false }]);
	assert.equal(document.body.textContent, "Next question");
	await render(<Gate answered={9} />);
	assert.equal(document.body.textContent, "Next question");
	await render(<Gate answered={10} />);
	assert.match(document.body.textContent!, /last few questions/);
});

test("a rating that can't be saved never locks the lesson", async t => {
	const { document, click } = await mount(t, <Gate answered={7} />, { items: [] }, true);
	await click(".study-check-thumbs button");
	await click(".study-check-end button");
	assert.equal(document.body.textContent, "Next question");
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
