"use client";

/** The gaps of a fill-in-the-blanks question, placed inside its rendered text. */
import { createContext, useContext, type ReactNode } from "react";
import type { Element, ElementContent, Root } from "hast";
import type { ExtraProps } from "streamdown";

/** Draws gap n, counting from 0. Without it the marker stays as written. */
export const QuestionGaps = createContext<((gap: number) => ReactNode) | null>(null);

/** Runs after sanitizing, so the question itself can't create inputs. */
export function rehypeQuestionGaps() {
	return function visit(parent: Root | Element) {
		const children: ElementContent[] = [];
		for (const node of parent.children) {
			if (node.type === "doctype") continue;
			if (node.type === "element" && !["a", "pre", "code", "button"].includes(node.tagName)) visit(node);
			if (node.type !== "text" || !node.value.includes("[[")) { children.push(node); continue; }
			for (const [index, part] of node.value.split(/\[\[(\d+)\]\]/).entries()) {
				if (index % 2) children.push({ type: "element", tagName: "question-gap", properties: { gap: part }, children: [] });
				else if (part) children.push({ type: "text", value: part });
			}
		}
		parent.children = children;
	};
}

export function QuestionGap({ node }: ExtraProps) {
	const draw = useContext(QuestionGaps);
	const gap = Number(node?.properties.gap);
	return draw ? draw(gap - 1) : <>{`[[${gap}]]`}</>;
}
