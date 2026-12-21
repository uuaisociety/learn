/** Shared Markdown/TeX boundaries for legacy delimiter compatibility and
 * display-only tool-content recovery. Source arguments are never rewritten. */
import {
	canParseTex, knownTexCommand, mapMathContent, numericPercentEscape, outsideTexComments,
	readContentSpans, recoverDocumentLayout, texRanges,
} from "./content-reader.ts";

const escaped = (text: string, i: number) => {
	let n = 0; while (i > 0 && text[--i] === "\\") n++;
	return n % 2 === 1;
};

/** Preserve the legacy list-continuation policy: indented display math
 * degrades to inline rather than disrupting list structure. Literal code
 * indentation is already protected by the shared reader. */
function indented(text: string, i: number): boolean {
	const prefix = text.slice(text.lastIndexOf("\n", i - 1) + 1, i);
	return prefix.length > 0 && /^[ \t]+$/.test(prefix);
}
function blockPosition(text: string, i: number): boolean {
	return /^[ \t]*$/.test(text.slice(text.lastIndexOf("\n", i - 1) + 1, i));
}

/** micromark closes native single-dollar spans at escaped dollars too.
 * Replace an intended literal dollar with equivalent dollar-free TeX before
 * tokenization. Code, prose, unbalanced spans and display dollars stay raw. */
function replaceEscapedDollars(content: string): string {
	let out = "";
	for (let i = 0; i < content.length; i++) {
		if (content[i] === "\\" && content[i + 1] === "$" && !escaped(content, i)) {
			out += "\\text{\\textdollar}"; i++;
		} else out += content[i];
	}
	return out;
}

const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const unescapedAt = (line: string, i: number) => i >= 0 && line.startsWith("$$", i) && !escaped(line, i);

/** Some models (Mistral 5 Flash/Nano) write display math with the fences on
 * the content lines: "$$P(+)=a\n=b.$$". micromark only closes a flow block on
 * a bare "$$" line and treats text after an opening "$$" as meta, so the block
 * swallows the following prose. Move such fences onto their own lines.
 * Display-only: code fences and single-line "$$x$$" are left untouched, and a
 * block is only rewritten once its closing "$$" has arrived. */
export function normalizeDisplayMathFences(markdown: string): string {
	if (!markdown.includes("$$")) return markdown;
	const lines = markdown.split("\n");
	const out: string[] = [];
	let fence: string | null = null;
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i]!;
		const f = FENCE.exec(line);
		if (fence) { if (f && f[1]![0] === fence[0] && f[1]!.length >= fence.length && !line.slice(f[0].length).trim()) fence = null; out.push(line); continue; }
		if (f) { fence = f[1]!; out.push(line); continue; }
		const open = /^([ \t]{0,3})\$\$/.exec(line);
		const rest = open ? line.slice(open[0].length) : "";
		// Opening fence: "$$" alone, or "$$content" whose rest holds no other "$$".
		if (!open || rest.includes("$$") && rest.trim() !== "") { out.push(line); continue; }
		// Find the closer: a line ending in an unescaped "$$" (bare or after content).
		// A "$$content" opener never spans a blank line in this authoring style; a bare
		// opener may (micromark allows blank lines in flow math), and finds its bare closer.
		let close = -1;
		for (let j = i + 1; j < lines.length; j++) {
			const l = lines[j]!.replace(/[ \t]+$/, "");
			if (FENCE.test(lines[j]!) || rest.trim() && l.trim() === "") break;
			if (unescapedAt(l, l.length - 2)) { close = j; break; }
		}
		if (close < 0) { out.push(line); continue; }
		const closeLine = lines[close]!.replace(/[ \t]+$/, "");
		const closeBody = closeLine.slice(0, -2);
		if (!rest.trim() && closeBody.trim() === "") { out.push(...lines.slice(i, close + 1)); i = close; continue; } // already well formed
		const body = [rest, ...lines.slice(i + 1, close), closeBody].filter((l, k, all) => l.trim() !== "" || (k > 0 && k < all.length - 1));
		out.push(open[1] + "$$", ...body, open[1] + "$$");
		i = close;
	}
	return out.join("\n");
}

/** A display block that aligns with "&" and breaks with "\\" but names no
 * environment cannot render; wrap it in aligned. One that closes an
 * environment it never opened gets the matching \begin. */
function alignBareDisplay(body: string): string {
	const end = /\\end\{([a-z]+\*?)\}\s*$/.exec(body);
	if (end && !/\\begin\{/.test(body)) return `\\begin{${end[1]}}\n${body.replace(/^\n+|\n+$/g, "")}`;
	if (/\\begin\{/.test(body) || !/(^|[^\\])&/.test(body) || !/\\\\/.test(body)) return body;
	return `\\begin{aligned}\n${body.replace(/^\n+|\n+$/g, "")}\n\\end{aligned}`;
}

/** Read old \(...\)/\[...\] syntax without touching literal content or
 * reparsing native math as Markdown. Dollar authoring remains native. */
export function transformMathDelimiters(source: string): string {
	const markdown = normalizeDisplayMathFences(source);
	let offset = 0;
	return readContentSpans(markdown).map(span => {
		const start = offset; offset += span.raw.length;
		if (process.env.LH_HOSTED === "1") {
			// Some tutor replies put a complete formula in inline code. Require
			// actual TeX and one balanced pair, never a fence or a code fragment.
			if (span.kind === "code" && span.inline) {
				const body = /^`\$([^$\r\n`]+)\$`$/.exec(span.raw)?.[1];
				if (body && /\\[a-zA-Z]+/.test(body) && canParseTex(body, false)) return "$" + body + "$";
			}
			// The math tokenizer pairs the first two currency signs in
			// "$5 and $10". Escape both for Markdown, without excluding $1x$.
			if (span.kind === "math" && span.open === "$" && /^\d[\d,.]*(?:\s+\p{L}+)*\s+$/u.test(span.body)
				&& /\d/.test(markdown[offset] ?? "")) return "\\$" + span.body + "\\$";
		}
		if (span.kind !== "math") return span.raw;
		if (span.open === "$") return "$" + replaceEscapedDollars(span.body) + span.close;
		if (span.open === "$$" && span.raw.startsWith("$$\n") && span.close === "$$") {
			const aligned = alignBareDisplay(span.body);
			return aligned === span.body ? span.raw : `$$\n${aligned}\n$$`;
		}
		if (span.open !== "\\(" && span.open !== "\\[") return span.raw;
		const body = span.body.trim();
		if (!body) return span.raw;
		if (span.open === "\\(") return `$$${body}$$`;
		if (indented(markdown, start)) return `$$${body.replace(/\s*\n\s*/g, " ")}$$`;
		const before = blockPosition(markdown, start) ? "" : "\n\n";
		const end = start + span.raw.length;
		const after = end === markdown.length || markdown[end] === "\n" ? "" : "\n\n";
		return `${before}$$\n${body}\n$$${after}`;
	}).join("");
}

const DEBRIS: Record<string, string> = {
	"\b": "\\b", "\t": "\\t", "\v": "\\v", "\f": "\\f", "\r": "\\r",
};

/** Recover JSON-swallowed command prefixes only in recognized math, never
 * in code or genuine TeX comments. Restore all debris in one pass. Physical
 * display newlines and CRLF remain source whitespace. Inline LF recovery is
 * limited to complete known n-command names. Under the approved typical-
 * model-authoring policy this includes newline+u→nu in inline math only;
 * already-correct commands are never decoded into whitespace. */
export function restoreMathEscapes(text: string): string {
	if (!/[\b\t\n\v\f\r]/.test(text)) return text;
	return mapMathContent(text, (body, display) => outsideTexComments(body, part => {
		const restored = part.replace(/[\b\t\v\f\r]/g, (char, offset: number) => {
			if (char === "\r" && part[offset + 1] === "\n") return char;
			const suffix = /^[A-Za-z]+/.exec(part.slice(offset + 1))?.[0];
			return suffix && knownTexCommand(DEBRIS[char]!.slice(1) + suffix) ? DEBRIS[char]! : char;
		});
		if (display) return restored;
		return restored.replace(/\n([A-Za-z]+)/g, (whole, suffix: string) =>
			knownTexCommand("n" + suffix) ? "\\n" + suffix : whole);
	}));
}

const commandSymbol = /[,;:!|{}%]/;
const UNIT_TEXT_COMMANDS = new Set([
	"text", "mathrm", "rm", "mathsf", "mathbf",
	"Omega", "mu", "circ", "degree",
]);

function isOverescapedControlSpace(
	inner: string,
	offset: number,
	runLength: number,
	allowBareInlineUnit: boolean,
): boolean {
	// A quantity followed by an equally encoded unit-like command is
	// evidence for a control space, not proof of the author's intent.
	if (!/[\d}\])][ \t]*$/.test(inner.slice(0, offset))) return false;
	const afterSpace = inner.slice(offset + runLength + 1);
	const follow = /^(\\+)([A-Za-z]+)/.exec(afterSpace);
	if (follow && follow[1]!.length === runLength) {
		return UNIT_TEXT_COMMANDS.has(follow[2]!) && knownTexCommand(follow[2]!);
	}
	// Bare unit symbols are less distinctive. Only infer them at the end of
	// an inline expression with independent evidence of the same escaping.
	return allowBareInlineUnit && /^[A-Za-z°Ωμ℃]{1,3}(?:\/[A-Za-z°Ωμ℃]{1,3})?(?:\^(?:\{[-+]?\d+\}|\d))?\s*$/.test(afterSpace);
}

/** Decode prefixes and row separators according to ORIGINAL TeX context.
 * A native pair is literal; an encoded pair supplies a factor, so an encoded
 * four-backslash row becomes TWO, never a command prefix. Unknown commands
 * without that structural evidence are left alone. */
function recoverCommandRuns(inner: string, display: boolean): string {
	const ranges = texRanges(inner);
	const inlineFactors = new Set<number>();
	if (!display) for (const m of inner.matchAll(/(\\+)([A-Za-z]+)/g)) {
		if (m[1]!.length % 2 !== 0 || m[2]!.length <= 1) continue;
		if (!ranges.some(r => m.index >= r.start && m.index < r.end) && knownTexCommand(m[2]!)) {
			inlineFactors.add(m[1]!.length);
		}
	}
	const recovered = inner.replace(/\\+/g, (run: string, offset: number) => {
		const contexts = ranges.filter(r => offset >= r.start && offset < r.end);
		if (contexts.some(r => r.kind === "row" || r.kind === "comment") || run.length % 2 !== 0) return run;
		const next = inner[offset + run.length] ?? "";
		const encoded = contexts.filter(r => r.kind === "encoded").at(-1);
		const word = /^[A-Za-z]+/.exec(inner.slice(offset + run.length))?.[0];
		if (encoded) {
			const factor = encoded.factor!;
			const rows = run.length % (2 * factor) === 0;
			const command = word
				? knownTexCommand(word)
				: next === " "
					? run.length === factor && isOverescapedControlSpace(inner, offset, run.length, false)
					: commandSymbol.test(next);
			if (run.length % factor === 0 && (rows || command)) return "\\".repeat(run.length / factor);
			return run;
		}
		if (next === "%") return numericPercentEscape(inner, offset + run.length) ? "\\" : run;
		if (word) return word.length > 1 && knownTexCommand(word) ? "\\" : run;
		if (next === " ") return isOverescapedControlSpace(inner, offset, run.length, inlineFactors.has(run.length)) ? "\\" : run;
		return next && commandSymbol.test(next) ? "\\" : run;
	});
	// Structural evidence is primary (parse success cannot prove row
	// preservation). As an additional guard, never turn parseable source into
	// a parse failure through partial command recovery.
	if (recovered !== inner && !canParseTex(recovered, display) && canParseTex(inner, display)) return inner;
	return recovered;
}

export function healOverescapedCommands(text: string): string {
	return text.includes("\\\\") ? mapMathContent(text, recoverCommandRuns) : text;
}

/** Presentation-only, language-independent recovery. Shape parsing, saved
 * identities, grading and model history must use the unprojected source. */
export function repairMathForDisplay(text: string): string {
	return healOverescapedCommands(restoreMathEscapes(recoverDocumentLayout(text)));
}
