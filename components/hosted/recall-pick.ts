import { hiddenToolRow } from "@/lib/hosted-tool-labels";
import type { GraphSnapshot } from "@/src/core";

/** One retrieval prompt from the student's own knowledge graph. */
export interface RecallItem {
	id: string;
	/** The cue: the proposition's short name. */
	cue: string;
	/** The answer: the proposition's full statement. */
	answer: string;
}

type PickInput = Pick<GraphSnapshot, "propositions" | "chains" | "nodeSessions">;

/** Answers longer than this would turn the small card into a reading task. */
const MAX_ANSWER_CHARS = 320;

/**
 * Pure: the recall item for this session, or null when nothing is relevant
 * (the transcript then keeps its ordinary Thinking indicator).
 *
 * Relevant means the proposition belongs to what this session is about:
 *   1. a direct prerequisite: a premise, from another session or file, of a
 *      chain that concludes in a proposition this session produced;
 *   2. otherwise, a proposition this session produced in an earlier turn.
 * Within each group the oldest comes first (the longest since it was met:
 * the best retrieval practice without a scheduler). `exclude` holds the items
 * already asked on this page, so a session never repeats one.
 */
export function pickRecall(graph: PickInput, chatId: string, exclude: ReadonlySet<string>): RecallItem | null {
	const inSession = new Set(graph.propositions.filter(p => graph.nodeSessions[p.id]?.includes(chatId)).map(p => p.id));
	if (inSession.size === 0) return null;
	const prerequisites = new Set<string>();
	for (const chain of graph.chains) {
		if (!inSession.has(chain.conclusion)) continue;
		for (const premise of chain.premises) if (!inSession.has(premise)) prerequisites.add(premise);
	}
	const usable = usableRecall(graph, exclude);
	const pick = usable.find(p => prerequisites.has(p.id)) ?? usable.find(p => inSession.has(p.id));
	return pick ? { id: pick.id, cue: pick.name.trim(), answer: pick.statement.trim() } : null;
}

function usableRecall(graph: Pick<PickInput, "propositions">, exclude: ReadonlySet<string>) {
	return graph.propositions
		.filter(p => typeof p?.name === "string" && typeof p.statement === "string" && !exclude.has(p.id) && p.name.trim() !== "" && p.statement.trim() !== "" && p.statement.length <= MAX_ANSWER_CHARS && p.name.trim() !== p.statement.trim())
		.sort((a, b) => (a.createdAt ?? "").localeCompare(b.createdAt ?? ""));
}

/** The desk can draw from any session. Ratings stay on this page. */
export function pickRecallAny(graph: Pick<PickInput, "propositions">, exclude: ReadonlySet<string>): RecallItem | null {
	const pick = usableRecall(graph, exclude)[0];
	return pick ? { id: pick.id, cue: pick.name.trim(), answer: pick.statement.trim() } : null;
}

interface TurnMessage {
	role: string;
	parts: ReadonlyArray<{ type: string; text?: string; state?: string }>;
}

/**
 * Pure: has the tutor's reply started? The tutor's reasoning ("Thinking"
 * rows) is still the wait; the first visible reply content of any kind
 * (prose with text, a plan or question part) ends it.
 */
export function replyStarted(messages: readonly TurnMessage[]): boolean {
	const last = messages.at(-1);
	if (!last || last.role !== "assistant") return false;
	return last.parts.some(part => {
		if (part.type.startsWith("tool-")) return !hiddenToolRow(part.type.slice(5), part.state);
		if (part.type === "text") return !!part.text?.trim();
		return part.type !== "reasoning" && part.type !== "step-start";
	});
}
