import {
	QUESTION_TOOLS, textPartMessageId, type LhMessage, type LhViewMessage, type LhViewPart, type TurnUsage,
} from "@/src/core";
import { answeredQuestions } from "@/lib/hosted-feedback";

/** A view group can contain several turns, and a single turn can contain
 * many model calls. The usage log marks the first assistant of each turn.
 * Learner inputs also delimit turns before stats arrive and on old records. */
export function feedbackTranscript(messages: readonly LhMessage[], view: readonly LhViewMessage[],
	turns: readonly Pick<TurnUsage, "messageId">[]) {
	const starts = new Set(turns.map(turn => turn.messageId));
	const prose = new Map<string, LhViewPart>();
	for (const group of view) {
		if (group.role !== "assistant") continue;
		for (const part of group.parts) {
			if (part.type !== "text" || !part.text?.trim()) continue;
			const id = textPartMessageId(part.id);
			if (id) prose.set(id, part);
		}
	}

	const answers = new Map<unknown, string>();
	const lastText = new Map<number, LhViewPart>();
	let turn = 0;
	let nextTurn = true;
	for (const message of messages) {
		if (message.role === "assistant") {
			if (message.provider === "synthetic" || message.stopReason === "error" || message.stopReason === "aborted") continue;
			if (nextTurn || starts.has(message.id)) turn++;
			nextTurn = false;
			const part = prose.get(message.id);
			if (part) lastText.set(turn, part);
		} else if (message.role === "user" || (message.role === "custom" &&
			["practice-thinking", "practice-next", "plugin-problem-submission", "probe-handoff"].includes(message.customType))) {
			nextTurn = true;
		} else if (message.role === "toolResult" && !message.isError && message.details &&
			((QUESTION_TOOLS as readonly string[]).includes(message.toolName) || message.lhQuestionOccurrence)) {
			nextTurn = true;
			// projectView attaches the exact result.details object to its pose.
			// It stays unambiguous even if a provider reuses a tool call id.
			if (message.toolName === "quiz" || message.toolName === "probe") answers.set(message.details, message.id);
		}
	}
	return { ends: new Set(lastText.values()), answers, answered: answeredQuestions(messages).length };
}
