/**
 * The tutorial's scripted mini-lesson, client-safe half: ids, copy and the small
 * builders the in-browser transport (components/tutorial/transport.ts) needs for replies it composes on the spot.
 * The fixed records are built on the server (src/hosted/tutorial-script.ts) with the real core
 * helpers and handed to the page as JSON.
 */
import type { GraphCostSummary, GraphSnapshot, LhMessage, QuestionAnswerData, SideChatThread, SourceDirectory } from "../src/core/index.ts";

export const TUTORIAL_CHAT_ID = "tutorial";
export const PRACTICE_CHAT_ID = "tutorial-practice";
export const LESSON_TITLE = "Why is the sky blue?";
export const PRACTICE_TITLE = "Practice: the colour of the sky";
export const PROBE_CALL = "call_tour_probe";
export const PREDICT_CALL = "call_tour_predict";
export const PROBLEM_CALL = "call_tour_problem";
export const PLAN_CALL_ID = "call_tour_plan";
export const TEACHING_ID = "tour_a5";

/** Everything the server prepares for one tour (plain JSON). */
export interface TutorialScript {
	/** Stage 1: the opening message and the prober's question. */
	opening: LhMessage[];
	probeAnswer: QuestionAnswerData;
	/** Added after the probe answer: assessment, hand-over, plan, predict question, plan block. */
	plan: LhMessage[];
	predictAnswer: QuestionAnswerData;
	/** The teaching after the predict answer, for a right and a wrong prediction. */
	teaching: { correct: LhMessage[]; wrong: LhMessage[] };
	practice: LhMessage[];
	graph: { before: GraphSnapshot; after: GraphSnapshot };
	/** The map's sources: only this lesson. */
	sources: SourceDirectory;
	costs: GraphCostSummary;
}

type Assistant = Extract<LhMessage, { role: "assistant" }>;
const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };

export function assistantText(id: string, text: string, timestamp = Date.now()): LhMessage {
	return { id, role: "assistant", content: [{ type: "text", text }], api: "openai-completions", provider: "uuais", model: "tutor", usage, stopReason: "stop", timestamp } as Assistant;
}

/** The reply to anything the student types that the tour has no script for. */
export function freeReplyText(upload: string | null): string {
	return upload
		? `I've read **${upload}**. In a real lesson I'd now work with your notes: explain them, quiz you on them, or link them to what we've covered. In this tour my answers are scripted, so this is as far as it goes.`
		: "In this tour my answers are scripted, so I can't reply to that properly. In your real lessons I answer exactly what you write, and you can steer the lesson at any time.";
}

export const PRACTICE_REPLY = "Thanks for your working. In a real practice session I'd read it step by step, tell you what holds and what doesn't, and show a model answer. In this tour, that's where it stops.";

export const SIDE_QUESTION = "What does scattering mean here?";
export const SIDE_QUOTE = "scattering";
export const SIDE_ANSWER = "Scattering is what happens when light hits something very small and bounces off in a new direction. In the sky, the \"something small\" is the nitrogen and oxygen molecules in the air. Short waves, like blue, are bounced around much more than long waves, like red. Your main lesson stays exactly where it was.";

export function sideThread(question: string, quotes: readonly string[], requestId?: string, now = Date.now()): SideChatThread {
	return {
		id: `side_${TEACHING_ID}`,
		anchor: { messageId: TEACHING_ID, partId: `${TEACHING_ID}-t0`, blockIndex: 0, blockText: "This teaching segment and its question." },
		open: true, createdAt: new Date(now).toISOString(),
		messages: [
			{ id: "tour_sq", role: "user", text: question, ...(quotes.length ? { quotes: [...quotes] } : {}), at: new Date(now).toISOString() },
			{ id: "tour_sa", role: "assistant", text: SIDE_ANSWER, at: new Date(now + 1).toISOString(), model: "uuais:tutor", ...(requestId ? { requestId } : {}) },
		],
	};
}
