import type { LhMessage } from "../src/core/native-messages.ts";
import type { QuestionAnswerData } from "../src/core/question-core.ts";

export const feedbackReasons = ["unknown_terms", "too_fast", "too_slow", "answer_key", "off_topic", "other"] as const;
export type FeedbackReason = typeof feedbackReasons[number];
export type ItemTarget = "message" | "quiz";
export interface ItemRating {
	target: ItemTarget;
	item: string;
	value: "up" | "down" | "cleared";
	reasons: FeedbackReason[];
}
export interface FeedbackState {
	items: ItemRating[];
	/** Questions answered in the session when the student last rated the lesson. */
	lessonAt?: number;
}

/** The lesson is first rated after this many answered questions, then each time that number doubles: 5, 10, 20, 40. */
const FIRST_LESSON_CHECK = 5;
export const MAX_LESSON_NOTE = 1000;
export function lessonCheckDue(answered: number, { lessonAt = 0 }: FeedbackState) {
	let next = FIRST_LESSON_CHECK;
	while (next <= lessonAt) next *= 2;
	return answered >= next;
}

export interface QuizMetric {
	result: "correct" | "incorrect" | "dont_know";
	kind: "predict" | "check" | "probe";
	note_is_question: boolean;
}

export function quizMetric(tool: string, answer: QuestionAnswerData): QuizMetric | undefined {
	if ((tool !== "quiz" && tool !== "probe") || answer.kind !== "quiz" || answer.dismissed) return;
	if (answer.dontKnow !== true && typeof answer.correct !== "boolean") return;
	const note = answer.thinking ?? answer.note;
	return {
		result: answer.dontKnow === true ? "dont_know" : answer.correct ? "correct" : "incorrect",
		kind: tool === "probe" ? "probe" : answer.questionType === "predict" ? "predict" : "check",
		note_is_question: typeof note === "string" && note.includes("?"),
	};
}

/** Graded quizzes, and practice problems with at least one submitted attempt, oldest first. */
export function answeredQuestions(messages: readonly LhMessage[]) {
	const answered: number[] = [];
	const problems = new Set<unknown>();
	for (const [index, message] of messages.entries()) {
		if (message.role === "toolResult") {
			if (!message.isError && message.details && quizMetric(message.toolName, message.details as unknown as QuestionAnswerData)) answered.push(index);
		} else if (message.role === "custom" && message.customType === "practice-thinking") {
			const problem = (message.details as { problemCallId?: string } | null)?.problemCallId;
			if (problems.has(problem)) continue;
			problems.add(problem);
			answered.push(index);
		}
	}
	return answered;
}
