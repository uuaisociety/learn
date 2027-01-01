import { questionParts } from "../../lib/hosted-question.ts";
import { studyChecks } from "../../lib/hosted-study-checks.ts";
import type { ChatRecord, ChatSummary } from "../core/contracts/chat.ts";
import { derivePlanStatusesLh } from "../core/contracts/plan.ts";
import { plainGaps } from "../core/question-formats.ts";
import { projectSessionEvidence } from "../core/session-evidence.ts";
import { parseRef } from "../../plugins/course-selector/src/atlas.ts";
import type { SessionLink } from "../../plugins/course-selector/src/store.ts";

export function sessionCourse(link?: SessionLink): ChatSummary["course"] {
	const ref = parseRef(link?.ref);
	if (ref && typeof link?.title === "string" && link.title.trim()) return { code: ref.code, title: link.title.trim() };
}

/** Count Unicode code points, but compare the cutoff with source offsets.
 * Keep the original text when the boundary lands just after a formula. */
export function questionSummary(question: string) {
	const prompt = plainGaps(question).trim();
	const prefix = Array.from(prompt).slice(0, 140).join("");
	if (prefix.length === prompt.length) return prompt;
	let start = 0;
	for (const { kind, raw } of questionParts(prompt)) {
		const end = start + raw.length;
		if (end > prefix.length) {
			if (start < prefix.length && (kind === "math" || kind === "environment")) {
				return prompt.slice(0, start).trimEnd() + "…";
			}
			break;
		}
		start = end;
	}
	return prefix;
}

/** Only graded answers count. A tool id can recur, so join by physical pose. */
export function deskSummary(record: ChatRecord, input?: unknown): Partial<ChatSummary> {
	const prompt = (input as { question?: unknown } | undefined)?.question;
	const fields: Partial<ChatSummary> = {};
	if (typeof prompt === "string" && prompt.trim()) fields.lastQuestion = questionSummary(prompt);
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
		if (!current || currentIndex < 0) return fields;
		const titles = tree.nodes.map(n => Array.from(n.title.trim()).slice(0, 60).join(""));
		// Only carry the extra route labels when compact. Long plans still
		// have the current and next titles and a numbered route.
		if (Buffer.byteLength(JSON.stringify(titles)) <= 400) fields.stepLabels = titles;
		const done = tree.nodes.flatMap((n, i) => visited.has(n.id) && i !== currentIndex ? [i] : []);
		fields.plan = { count: titles.length, currentIndex, current: titles[currentIndex]!, ...(titles[currentIndex + 1] ? { next: titles[currentIndex + 1] } : {}) };
		// In-order visits are implicit. Preserve jumps and revisits without a second tree.
		if (done.length !== currentIndex || done.some((n, i) => n !== i)) fields.visitedSteps = done;
		const { checks, previous } = studyChecks(record, new Set(tree.nodes.map(n => n.id)), current);
		const here = checks.get(current);
		const before = previous ? checks.get(previous) : undefined;
		const right = (here?.right ?? 0) + (before?.right ?? 0);
		const total = (here?.total ?? 0) + (before?.total ?? 0);
		if (total) fields.checks = { right, total };
	} catch { /* A malformed optional projection must not hide a session. */ }
	return fields;
}
