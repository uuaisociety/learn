import type { ChatRecord, ChatSummary } from "../core/contracts/chat.ts";
import { derivePlanStatusesLh } from "../core/contracts/plan.ts";
import { projectSessionEvidence } from "../core/session-evidence.ts";
import { parseRef } from "../../plugins/course-selector/src/atlas.ts";
import type { SessionLink } from "../../plugins/course-selector/src/store.ts";

export function sessionCourse(link?: SessionLink): ChatSummary["course"] {
	const ref = parseRef(link?.ref);
	if (ref && typeof link?.title === "string" && link.title.trim()) return { code: ref.code, title: link.title.trim() };
}

/** Only graded answers count. A tool id can recur, so join by physical pose. */
export function deskSummary(record: ChatRecord, input?: unknown): Partial<ChatSummary> {
	const prompt = (input as { question?: unknown } | undefined)?.question;
	const fields: Partial<ChatSummary> = {};
	if (typeof prompt === "string" && prompt.trim()) fields.lastQuestion = Array.from(prompt.trim()).slice(0, 140).join("");
	try {
		const { tree, messages } = record;
		if (record.kind === "practice") {
			const last = projectSessionEvidence(record)?.events.findLast(e => e.kind === "problem" || e.kind === "outcome");
			if (last?.kind === "outcome") fields.concluded = true;
		}
		if (!tree || !Array.isArray(tree.nodes) || !tree.nodes.length ||
			!tree.nodes.every(n => typeof n?.id === "string" && n.id && typeof n.title === "string" && n.title.trim())) return fields;
		const { current, visited } = derivePlanStatusesLh(tree, messages);
		const currentIndex = tree.nodes.findIndex(n => n.id === current);
		if (currentIndex < 0) return fields;
		const titles = tree.nodes.map(n => Array.from(n.title.trim()).slice(0, 60).join(""));
		// Only carry the extra route labels when compact. Long plans still
		// have the current and next titles and a numbered route.
		if (Buffer.byteLength(JSON.stringify(titles)) <= 400) fields.stepLabels = titles;
		const done = tree.nodes.flatMap((n, i) => visited.has(n.id) && i !== currentIndex ? [i] : []);
		fields.plan = { count: titles.length, currentIndex, current: titles[currentIndex]!, ...(titles[currentIndex + 1] ? { next: titles[currentIndex + 1] } : {}) };
		// In-order visits are implicit. Preserve jumps and revisits without a second tree.
		if (done.length !== currentIndex || done.some((n, i) => n !== i)) fields.visitedSteps = done;
		const events = projectSessionEvidence(record)?.events;
		if (!events) return fields;
		const poses = new Map<string, string>();
		let previous: string | undefined;
		const ids = new Set(tree.nodes.map(n => n.id));
		for (const e of events) {
			if (e.kind !== "question" || !e.nodeId || !ids.has(e.nodeId)) continue;
			poses.set(e.messageIndex + ":" + e.partIndex, e.nodeId);
			if (e.nodeId !== current) previous = e.nodeId;
		}
		let right = 0, total = 0;
		for (const e of events) {
			if (e.kind !== "answer" || !e.pose || typeof e.correct !== "boolean") continue;
			const node = poses.get(e.pose.messageIndex + ":" + e.pose.partIndex);
			if (!node || (node !== current && node !== previous)) continue;
			total++;
			if (e.correct) right++;
		}
		if (total) fields.checks = { right, total };
	} catch { /* A malformed optional projection must not hide a session. */ }
	return fields;
}
