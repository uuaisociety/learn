/** The ways a written question can be asked, their authoring rules and local marking.
 *
 * Every written question is one `explain` (or `recall`) call: the tutor commits the answer
 * first and judges the reply itself. `format` decides the card. Only the gaps, and the choice
 * of line in a worked solution, are marked here.
 *
 * The gap markers and answer matching come from the Formats plugin by Jeshroop
 * (https://github.com/Jeshroop/learnharness-plugins, AGPL-3.0-only). */
import { Type } from "typebox";
import { stripModelValueDebris } from "./value-debris.ts";

export const WRITTEN_FORMATS = ["free_text", "own_words", "fill_blanks", "find_mistake", "debate", "code"] as const;
export type WrittenFormat = (typeof WRITTEN_FORMATS)[number];
/** What a student can ask for instead of the question they got. */
export type QuestionStyle = WrittenFormat | "multiple_choice";
export const QUESTION_STYLES: Record<QuestionStyle, string> = {
	multiple_choice: "Multiple choice", free_text: "Free text", own_words: "In my own words",
	fill_blanks: "Fill in the blanks", find_mistake: "Find the mistake", debate: "Debate", code: "Coding",
};
export const MAX_DEBATE_ROUNDS = 4;
const MAX_GAPS = 8;
const MAX_STEPS = 10;

export interface QuestionGap { accept: string[]; tolerance?: number; hint?: string }
export interface WrittenFields {
	format?: string;
	reason?: string;
	blanks?: QuestionGap[];
	steps?: string[];
	mistakeStep?: number;
	language?: string;
	starterCode?: string;
}

export const reasonField = Type.String({
	description: "Always include it. One short line shown to the student: why this type of question suits this moment. Never hint at the answer.",
});
/** The optional fields of a written question. Unused ones are left out of the call. */
export const writtenFields = {
	format: Type.Optional(Type.String()),
	reason: Type.Optional(reasonField),
	blanks: Type.Optional(Type.Array(Type.Object({
		accept: Type.Array(Type.String(), { minItems: 1, description: "Every answer you would accept: other wordings, symbols, units. Case, spacing and equal numbers match automatically." }),
		tolerance: Type.Optional(Type.Number({ minimum: 0, description: "Allowed difference for a rounded number." })),
		hint: Type.Optional(Type.String({ description: "A word or two shown in the empty gap, such as 'a number'." })),
	}), { description: "fill_blanks only. One entry per gap, in order." })),
	steps: Type.Optional(Type.Array(Type.String(), { description: "find_mistake only. The worked solution, one line per item, without numbering. At most one line introduces a mistake." })),
	mistakeStep: Type.Optional(Type.Integer({ description: "find_mistake only. The number of the line that introduces the mistake, counting from 1. 0 when the whole solution is right." })),
	language: Type.Optional(Type.String({ description: "code only. The programming language, such as 'python'." })),
	starterCode: Type.Optional(Type.String({ description: "code only. Optional code to start from. Never the solution." })),
};

const optionalFields = Object.keys(writtenFields);
/** Models often fill fields they don't use with null, "" or []. */
export function dropUnusedFields<T>(args: T): T {
	if (!args || typeof args !== "object" || Array.isArray(args)) return args;
	const entries = Object.entries(args);
	const kept = entries.filter(([key, value]) => !optionalFields.includes(key) ||
		!(value === null || value === "" || (Array.isArray(value) && !value.length)));
	return kept.length === entries.length ? args : Object.fromEntries(kept) as T;
}

/** An unknown or missing format is a plain written question, unless its fields say otherwise. */
export function writtenFormat(input: unknown): WrittenFormat {
	const fields = (input ?? {}) as WrittenFields;
	const named = typeof fields.format === "string" ? stripModelValueDebris(fields.format) : "";
	const known = WRITTEN_FORMATS.find(format => format === named);
	if (known) return known;
	return fields.blanks?.length ? "fill_blanks" : fields.steps?.length ? "find_mistake" : "free_text";
}

// ─── gaps ───────────────────────────────────────────────────────────────────

const marker = () => /\[\[(\d+)\]\]/g;
/** Where the renderer shows maths or code. */
const PROTECTED = /\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|\\\([\s\S]+?\\\)|(`+)[\s\S]*?\1|(?<!\\)\$[^$\n]+?(?<!\\)\$/g;

/** For one-line previews, where a gap can't be filled in. */
export const plainGaps = (question: string) => question.replace(marker(), "____");

function gapProblems(question: string, gaps: readonly QuestionGap[]): string[] {
	const problems: string[] = [];
	if (!gaps.length) return ["fill_blanks needs `blanks`, with the accepted answers for each gap."];
	if (gaps.length > MAX_GAPS) problems.push(`Use at most ${MAX_GAPS} gaps.`);
	const spans = Array.from(question.matchAll(PROTECTED), match => [match.index, match.index + match[0].length] as const);
	const seen: number[] = [];
	for (const match of question.matchAll(marker())) {
		const gap = Number(match[1]);
		if (seen.includes(gap)) problems.push(`[[${gap}]] appears twice. Use each gap once.`);
		seen.push(gap);
		if (spans.some(([start, end]) => match.index >= start && match.index < end)) {
			problems.push(`[[${gap}]] is inside maths or code. End the formula before the gap and start it again after.`);
		}
	}
	for (let gap = 1; gap <= gaps.length; gap++) if (!seen.includes(gap)) problems.push(`\`question\` has no [[${gap}]].`);
	for (const gap of seen) if (gap < 1 || gap > gaps.length) problems.push(`\`question\` has [[${gap}]] but \`blanks\` has ${gaps.length} entries.`);
	if (gaps.some(gap => !gap.accept.some(answer => answer.trim()))) problems.push("Every gap needs an accepted answer.");
	return problems;
}

const SUPERSCRIPTS = "⁰¹²³⁴⁵⁶⁷⁸⁹";
/** Case, spacing, quotes, dashes and a final full stop don't matter. Spaces between words do. */
const normalizeText = (value: string) => value
	// NFKC would turn 10⁸ into 108 and 1½ into 11⁄2.
	.replace(/[⁺⁻]?[⁰¹²³⁴⁵⁶⁷⁸⁹]+/g, run => "^" + [...run].map(c => c === "⁻" ? "-" : c === "⁺" ? "+" : SUPERSCRIPTS.indexOf(c)).join(""))
	.replace(/(\d)([¼½¾\u2150-\u215E])/g, "$1 $2")
	.normalize("NFKC")
	// A formula may be typed with or without its dollar signs.
	.replace(/^\s*\$+|\$+\s*$/g, "")
	.replace(/[‘’‛′]/g, "'").replace(/[“”‟″]/g, "\"").replace(/[−–—]/g, "-").replace(/⁄/g, "/")
	.replace(/\s+/g, " ").trim().replace(/[.。]+$/, "")
	.replace(/\s*([^\p{L}\p{N}\s])\s*/gu, "$1")
	// "9.8 m" is "9.8m", but 1 1/2 keeps its space.
	.replace(/(\p{N}) (?=\p{L})/gu, "$1")
	.replace(/(\p{L})\^(?=[+-]?\d)/gu, "$1")
	.toLowerCase();

function parseNumber(value: string): number {
	const text = normalizeText(value);
	const mixed = /^([+-]?)(\d+) (\d+)\/(\d+)$/.exec(text);
	if (mixed) return (mixed[1] === "-" ? -1 : 1) * (Number(mixed[2]) + Number(mixed[3]) / Number(mixed[4]));
	const compact = text.replace(/\s+/g, "");
	const scientific = /^(?:([+-]?(?:\d+\.?\d*|\.\d+))[×x*·])?10\^([+-]?\d+)$/.exec(compact);
	if (scientific) return Number(scientific[1] ?? 1) * 10 ** Number(scientific[2]);
	const fraction = /^([+-]?\d+(?:\.\d+)?)\/(\d+(?:\.\d+)?)$/.exec(compact);
	if (fraction) return Number(fraction[1]) / Number(fraction[2]);
	// A decimal comma, except before three digits, where it may separate thousands.
	const decimal = /^[+-]?\d+,(?:\d{1,2}|\d{4,})$/.test(compact) ? compact.replace(",", ".") : compact;
	return /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/.test(decimal) ? Number(decimal) : NaN;
}

export function gapMatches(given: string, { accept, tolerance }: QuestionGap): boolean {
	if (!given.trim()) return false;
	const number = parseNumber(given);
	return accept.some(answer => {
		const target = parseNumber(answer);
		if (Number.isFinite(number) && Number.isFinite(target)) return Math.abs(number - target) <= (tolerance ?? 1e-9 * Math.max(1, Math.abs(target)));
		return normalizeText(given) === normalizeText(answer);
	});
}

// ─── authoring rules ────────────────────────────────────────────────────────

/** Empty means the card can be shown and answered. */
export function writtenProblems(input: WrittenFields & { question: string }): string[] {
	const format = writtenFormat(input);
	if (format === "fill_blanks") return gapProblems(input.question, input.blanks ?? []);
	if (format === "find_mistake") {
		const steps = input.steps ?? [], problems: string[] = [];
		if (steps.length < 2 || steps.length > MAX_STEPS) problems.push(`find_mistake needs \`steps\` with 2 to ${MAX_STEPS} lines.`);
		if (steps.some(step => !step.trim())) problems.push("A line in `steps` is empty.");
		if (!Number.isInteger(input.mistakeStep) || input.mistakeStep! < 0 || input.mistakeStep! > steps.length)
			problems.push("find_mistake needs `mistakeStep`, the number of the line that introduces the mistake, or 0 when every line is right.");
		return problems;
	}
	return [];
}

// ─── debates ────────────────────────────────────────────────────────────────

/** A posed question with its reply, from the saved record or the page. */
export interface PosedQuestion {
	tool: string;
	input: unknown;
	answer?: { dismissed?: boolean; dontKnow?: boolean; endedDebate?: boolean; text?: string };
}

const nodeOf = (question: PosedQuestion) => (question.input as { nodeId?: unknown } | null)?.nodeId;
export const isDebate = ({ tool, input }: PosedQuestion) => tool === "explain" && writtenFormat(input) === "debate";
const open = ({ answer }: PosedQuestion) => !!answer && !answer.dismissed && !answer.dontKnow && !answer.endedDebate;

/** The rounds up to `index`, oldest first. A debate question straight after an answered one on the
 * same step is its next round, so the tutor has no state to keep. */
export function debateRounds(questions: readonly PosedQuestion[], index = questions.length - 1): PosedQuestion[] {
	const last = questions[index];
	if (!last || !isDebate(last)) return [];
	const rounds = [last];
	for (let i = index - 1; i >= 0; i--) {
		const before = questions[i]!;
		if (!isDebate(before) || !open(before) || nodeOf(before) !== nodeOf(last)) break;
		rounds.unshift(before);
	}
	return rounds;
}

/** Why the next debate question can't be asked, or nothing. */
export function debateProblem(earlier: readonly PosedQuestion[], next: PosedQuestion): string | undefined {
	const last = earlier.at(-1);
	if (!last?.answer || !isDebate(next) || !isDebate(last) || last.answer.dismissed || nodeOf(last) !== nodeOf(next)) return;
	if (open(last) && debateRounds(earlier).length < MAX_DEBATE_ROUNDS) return;
	return "This debate is over. Write your verdict first: what held up, where the explanation broke, and the correct idea. Then use another type of question, or go on to the next step.";
}
