import assert from "node:assert/strict";
import { test } from "node:test";
import {
	claimSessionQuestion, clearRating, dismissSessionQuestion, eligibleForSessionQuestion, rateItem, rateSession, readFeedback,
} from "../components/hosted/feedback.ts";
import { quizMetric } from "../src/hosted/feedback.ts";

test("the session question requires an eligible pause and is asked only once", () => {
	const ready = { tutorTurns: 8, questionOpen: false, state: { items: [] }, pause: "leaving" } as const;
	for (const pause of ["leaving", "plan_completed", "step_closed"] as const) {
		assert.equal(eligibleForSessionQuestion({ ...ready, state: { items: [] }, pause }), true);
	}
	for (const change of [{ tutorTurns: 7 }, { questionOpen: true }, { pause: null },
		{ state: { items: [], sittingClaimed: true } }, { state: { items: [], promptClaimed: true } }, { state: { items: [], session: { value: "dismissed" as const, reasons: [] } } },
		{ state: { items: [], session: { value: 5 as const, reasons: [] } } }]) {
		assert.equal(eligibleForSessionQuestion({ ...ready, state: { items: [] }, ...change }), false);
	}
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

test("the client sends strict item, session and claim requests", async t => {
	const calls: unknown[] = [];
	t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
		calls.push([url, init.method ?? "GET", init.body && JSON.parse(String(init.body))]);
		return Response.json(url.endsWith("feedback-prompt") ? { claimed: true } : { items: [] });
	});
	assert.deepEqual(await readFeedback("chat"), { items: [] });
	await rateItem("chat", "message", "m", "up");
	await rateItem("chat", "quiz", "a", "down", ["answer_key"]);
	await clearRating("chat", "quiz", "a");
	assert.equal(await claimSessionQuestion("chat"), true);
	await rateSession("chat", 4);
	await dismissSessionQuestion("chat");
	const url = "/api/hosted/feedback?chatId=chat";
	assert.deepEqual(calls, [
		[url, "GET", undefined],
		[url, "POST", { target: "message", item: "m", value: "up", reasons: [] }],
		[url, "POST", { target: "quiz", item: "a", value: "down", reasons: ["answer_key"] }],
		[url, "POST", { target: "quiz", item: "a", value: "cleared", reasons: [] }],
		["/api/hosted/sessions/chat/feedback-prompt", "POST", {}],
		["/api/hosted/feedback", "POST", { target: "session", chatId: "chat", value: 4, reasons: [] }],
		["/api/hosted/feedback", "POST", { target: "session", chatId: "chat", value: "dismissed", reasons: [] }],
	]);
});
