import {
	PRACTICE_CONCLUDE_TOOL, QUESTION_TOOLS, posedPluginQuestionOfPart, textPartMessageId,
	type LhMessage, type LhViewMessage, type LhViewPart, type PlanTree, type TurnUsage,
} from "@/src/core";

/** A view group can contain several turns, and a single turn can contain
 * many model calls. The usage log marks the first assistant of each turn.
 * Learner inputs also delimit turns before stats arrive and on old records. */
export function feedbackTranscript(messages: readonly LhMessage[], view: readonly LhViewMessage[],
	turns: readonly Pick<TurnUsage, "messageId">[], tree: PlanTree | null) {
	const starts = new Set(turns.map(turn => turn.messageId));
	const nodes = new Set(tree?.nodes.map(node => node.id));
	const advanced = new Set<unknown>();
	const prose = new Map<string, LhViewPart>();
	let current: string | undefined;
	for (const group of view) {
		if (group.role !== "assistant") continue;
		for (const part of group.parts) {
			if (part.type === "text" && part.text?.trim()) {
				const id = textPartMessageId(part.id);
				if (id) prose.set(id, part);
			}
			const plugin = posedPluginQuestionOfPart(part);
			if (part.pluginQuestion ? plugin?.variant !== "teach" : part.type !== "tool-quiz" && part.type !== "tool-explain") continue;
			const node = ((plugin?.input ?? part.input) as { nodeId?: string } | undefined)?.nodeId;
			if (!node || !nodes.has(node)) continue;
			// projectView attaches the exact result.details object to its pose.
			// It stays unambiguous even if a provider reuses a tool call id.
			if (current && node !== current && part.state === "output-available" && part.output) advanced.add(part.output);
			current = node;
		}
	}

	const answers = new Map<unknown, string>();
	const lastText = new Map<number, LhViewPart>();
	let tutorTurns = 0;
	let nextTurn = true;
	let pauseId: string | null = null;
	for (const message of messages) {
		if (message.role === "assistant") {
			if (message.provider === "synthetic" || message.stopReason === "error" || message.stopReason === "aborted") continue;
			if (nextTurn || starts.has(message.id)) tutorTurns++;
			nextTurn = false;
			const part = prose.get(message.id);
			if (part) lastText.set(tutorTurns, part);
		} else if (message.role === "user" || (message.role === "custom" &&
			["practice-thinking", "practice-next", "plugin-problem-submission", "probe-handoff"].includes(message.customType))) {
			nextTurn = true;
			pauseId = null;
		} else if (message.role === "toolResult" && !message.isError) {
			if (message.toolName === PRACTICE_CONCLUDE_TOOL && (message.details as { outcome?: string } | null)?.outcome !== "dismissed") {
				pauseId = message.id;
			} else if (message.details && ((QUESTION_TOOLS as readonly string[]).includes(message.toolName) || message.lhQuestionOccurrence)) {
				nextTurn = true;
				pauseId = advanced.has(message.details) ? message.id : null;
				if (message.toolName === "quiz" || message.toolName === "probe") answers.set(message.details, message.id);
			}
		}
	}
	return { ends: new Set(lastText.values()), answers, tutorTurns, pauseId: pauseId?.startsWith("c_") ? null : pauseId };
}
