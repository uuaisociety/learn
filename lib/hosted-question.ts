import { type ContentSpan, readContentSpans, texRanges } from "../src/core/content-reader.ts";

type QuestionPart = { kind: ContentSpan["kind"] | "environment"; raw: string };

/** Keep the transcript's code and math boundaries. A tutor can also write a
 * standalone environment without surrounding dollar signs. */
export function questionParts(source: string): QuestionPart[] {
	if (!source.includes("$") && !source.includes("\\")) return [{ kind: "prose", raw: source }];
	return readContentSpans(source).flatMap<QuestionPart>(span => {
		// The hosted transcript recovers a single TeX formula in inline code.
		if (span.kind === "code" && span.inline && /^`\$[^$`]+\$`$/.test(span.raw)) {
			return [{ kind: "math", raw: span.raw }];
		}
		if (span.kind !== "prose" || !span.raw.includes("\\begin")) return [span];
		const parts: QuestionPart[] = [];
		let offset = 0;
		for (const { start, end, kind } of texRanges(span.raw)) {
			if (start < offset || kind === "comment" || !span.raw.startsWith("\\begin", start)) continue;
			if (start > offset) parts.push({ kind: "prose", raw: span.raw.slice(offset, start) });
			parts.push({ kind: "environment", raw: span.raw.slice(start, end) });
			offset = end;
		}
		if (offset < span.raw.length) parts.push({ kind: "prose", raw: span.raw.slice(offset) });
		return parts;
	});
}
