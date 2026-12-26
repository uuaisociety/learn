import assert from "node:assert/strict";
import { test } from "node:test";
import { clearRating, rateItem, rateLesson, readFeedback } from "../components/hosted/feedback.ts";
import { answeredQuestions, lessonCheckDue, quizMetric } from "../lib/hosted-feedback.ts";
import { lessonExcerpt } from "../src/hosted/feedback.ts";
import { newAnswerResult, newThinkingMessage, newUserMessage, type LhMessage, type QuestionAnswerData } from "../src/core/index.ts";

const quizAnswer = (changes: Partial<QuestionAnswerData> = {}): QuestionAnswerData => ({ kind: "quiz", questionText: "Which?", dontKnow: false,
	correct: true, options: [{ index: 1, label: "One" }, { index: 2, label: "Two" }], answers: [{ label: "Two" } as never], answeredAt: "now", ...changes });
const assistant = (...content: unknown[]) => ({ id: "a", role: "assistant", content } as LhMessage);

test("the lesson is rated after 5, 10, 20, 40 answered quizzes or practice problems, and so on", () => {
	assert.deepEqual([4, 5, 9].map(n => lessonCheckDue(n, { items: [] })), [false, true, true]);
	const asked: number[] = [];
	for (let n = 1; n <= 100; n++) if (lessonCheckDue(n, { items: [], lessonAt: asked.at(-1) })) asked.push(n);
	assert.deepEqual(asked, [5, 10, 20, 40, 80]);
	// A late rating counts for the step it passed, not as a new starting point.
	assert.deepEqual([9, 10].map(n => lessonCheckDue(n, { items: [], lessonAt: 7 })), [false, true]);
	assert.deepEqual([19, 20].map(n => lessonCheckDue(n, { items: [], lessonAt: 15 })), [false, true]);
	const messages = [
		newAnswerResult("1", "quiz", quizAnswer()), newAnswerResult("2", "probe", quizAnswer({ dontKnow: true, correct: undefined })),
		newAnswerResult("3", "quiz", quizAnswer({ dismissed: true })), newAnswerResult("4", "recall", quizAnswer({ kind: "explain" })),
		newUserMessage("Why?"), newThinkingMessage("p", "First try"), newThinkingMessage("p", "Second try"), newThinkingMessage("q", "Other"),
	];
	assert.deepEqual(answeredQuestions(messages), [0, 1, 5, 7]);
});

test("the shared excerpt holds the last question, the student's answer and the reply that followed", () => {
	const messages = [assistant({ type: "text", text: "Earlier" }), newAnswerResult("1", "quiz", quizAnswer({ correct: false, thinking: "Because" })),
		assistant({ type: "thinking", thinking: "hidden" }, { type: "text", text: "Not quite." }), assistant({ type: "text", text: "Next." })];
	assert.deepEqual(lessonExcerpt(messages, 1), { question: "Which?\n- One\n- Two", answer: "Two (not correct) \nThinking: Because", reply: "Not quite.\n\nNext." });
	assert.equal(lessonExcerpt([newAnswerResult("1", "quiz", quizAnswer({ dontKnow: true, answers: [] }))], 0).answer, "Don't know");
	const practice = [assistant({ type: "toolCall", id: "p", name: "problem", arguments: { statement: "Solve" } }), newThinkingMessage("p", "x = 2"), assistant({ type: "text", text: "Yes." })];
	assert.deepEqual(lessonExcerpt(practice, 1), { question: "Solve", answer: "x = 2", reply: "Yes." });
	assert.equal(lessonExcerpt([...practice.slice(0, 2), assistant({ type: "text", text: "y".repeat(9000) })], 1).reply.length, 8000);
});

test("only graded quizzes and probes yield closed categories, and only the question note counts", () => {
	const answer = { kind: "quiz" as const, answers: [], dontKnow: false, correct: true, questionText: "Private?", answeredAt: "now",
		readingThinking: "What?", thinking: "Private", questionType: "predict" as const };
	assert.deepEqual(quizMetric("quiz", answer), { kind: "predict", result: "correct", note_is_question: false });
	assert.deepEqual(quizMetric("quiz", { ...answer, correct: false, questionType: "check", thinking: "a?b" }),
		{ kind: "check", result: "incorrect", note_is_question: true });
	assert.deepEqual(quizMetric("probe", { ...answer, dontKnow: true, thinking: undefined, note: "?" }),
		{ kind: "probe", result: "dont_know", note_is_question: true });
	assert.equal(quizMetric("quiz", { ...answer, dismissed: true }), undefined);
	assert.equal(quizMetric("quiz", { ...answer, correct: undefined }), undefined);
	assert.equal(quizMetric("ask_user_question", answer), undefined);
	assert.equal(quizMetric("recall", answer), undefined);
});

test("the client sends strict item and lesson requests", async t => {
	const calls: unknown[] = [];
	t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
		calls.push([url, init.method ?? "GET", init.body && JSON.parse(String(init.body))]);
		return Response.json({ items: [] });
	});
	assert.deepEqual(await readFeedback("chat"), { items: [] });
	await rateItem("chat", "message", "m", "up");
	await rateItem("chat", "quiz", "a", "down", ["answer_key"]);
	await clearRating("chat", "quiz", "a");
	await rateLesson("chat", "up", "  ", false);
	await rateLesson("chat", "down", " Too fast ", true);
	const url = "/api/hosted/feedback?chatId=chat";
	assert.deepEqual(calls, [
		[url, "GET", undefined],
		[url, "POST", { target: "message", item: "m", value: "up", reasons: [] }],
		[url, "POST", { target: "quiz", item: "a", value: "down", reasons: ["answer_key"] }],
		[url, "POST", { target: "quiz", item: "a", value: "cleared", reasons: [] }],
		[url, "POST", { target: "lesson", value: "up", excerpt: false }],
		[url, "POST", { target: "lesson", value: "down", note: "Too fast", excerpt: true }],
	]);
});
