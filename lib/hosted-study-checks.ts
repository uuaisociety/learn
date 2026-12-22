import type { ChatRecord } from "../src/core/contracts/chat.ts";
import { projectSessionEvidence } from "../src/core/session-evidence.ts";

/** Match the physical question occurrence, even when a tool id is reused. */
export function studyChecks(record: ChatRecord, ids: Set<string>, current: string) {
	const events = projectSessionEvidence(record)?.events ?? [];
	const poses = new Map<string, string>();
	const checks = new Map<string, { right: number; total: number; confidence: number[] }>();
	let previous: string | undefined;
	for (const e of events) {
		if (e.kind !== "question" || !e.nodeId || !ids.has(e.nodeId)) continue;
		poses.set(e.messageIndex + ":" + e.partIndex, e.nodeId);
		if (e.nodeId !== current) previous = e.nodeId;
	}
	for (const e of events) {
		if (e.kind !== "answer" || !e.pose || typeof e.correct !== "boolean") continue;
		const node = poses.get(e.pose.messageIndex + ":" + e.pose.partIndex);
		if (!node) continue;
		const count = checks.get(node) ?? { right: 0, total: 0, confidence: [] as number[] };
		count.total++;
		if (e.correct) count.right++;
		if (e.confidence !== undefined && e.confidence >= 0 && e.confidence <= 100) count.confidence.push(e.confidence);
		checks.set(node, count);
	}
	return { checks, previous };
}
