import type { Element, ElementContent, Root } from "hast";
import type { ExtraProps } from "streamdown";
import { parseRef, refWithTerm } from "@/plugins/course-selector/src/atlas.ts";

/** Tutors sometimes wrap a reference in a link of their own, which would be blocked. */
export const unwrapAtlasLinks = (text: string) => text.replace(/\[[^[\]\n]*\]\(\[?(atlas:[^[\]\s()]+)\]?\)/g, "[$1]");

// Run after sanitization. Only create a local destination from a validated
// reference, leaving ordinary links to Streamdown's link safety dialog.
export function rehypeAtlasReferences() {
	function visit(parent: Root | Element) {
		const children: ElementContent[] = [];
		for (const node of parent.children) {
			if (node.type === "doctype") continue;
			if (node.type === "element" && !["a", "pre", "code", "button"].includes(node.tagName)) visit(node);
			if (node.type !== "text" || !node.value.includes("[atlas:")) {
				children.push(node);
				continue;
			}
			let start = 0;
			for (const match of node.value.matchAll(/\[atlas:([^\[\]\s]+)\]/g)) {
				const ref = parseRef(match[1]);
				if (!ref) continue;
				if (match.index > start) children.push({ type: "text", value: node.value.slice(start, match.index) });
				children.push({ type: "element", tagName: "atlas-ref", properties: { reference: refWithTerm(ref, ref.term) }, children: [] });
				start = match.index + match[0].length;
			}
			if (start < node.value.length) children.push({ type: "text", value: node.value.slice(start) });
		}
		parent.children = children;
	}
	return visit;
}

export function AtlasReference({ node }: ExtraProps) {
	const ref = parseRef(node?.properties.reference);
	if (!ref) return null;
	return <a className="font-medium text-primary underline" href={`/courses#atlas=${encodeURIComponent(refWithTerm(ref, ref.term))}`}>{ref.code}</a>;
}
