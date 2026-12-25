"use client";

/** Links to a page of the student's own course materials, in any AI message.
 * Kept apart from the materials page, which itself renders messages. */
import { createContext, useContext, type ReactNode } from "react";
import type { Element, Root } from "hast";
import type { ExtraProps } from "streamdown";
import { FileTextIcon } from "lucide-react";
import type { ArtifactPartProps, LhViewPart } from "@/src/core";
import { materialLink } from "@/lib/hosted-materials";

export type Opener = (file: string, page: number, name?: string) => void;
export const OpenMaterial = createContext<Opener | null>(null);

/** Runs after sanitizing. Only a well-formed link to a file becomes a button. */
export function rehypeMaterialLinks() {
	return function visit(parent: Root | Element) {
		for (const node of parent.children) {
			if (node.type !== "element") continue;
			const link = node.tagName === "a" ? materialLink(String(node.properties.href ?? "")) : null;
			if (!link) { visit(node); continue; }
			node.tagName = "material-ref";
			node.properties = { file: link.file, page: String(link.page) };
		}
	};
}
export function MaterialReference({ node, children }: ExtraProps & { children?: ReactNode }) {
	const open = useContext(OpenMaterial);
	const link = materialLink(`#material-${node?.properties.file}-${node?.properties.page}`);
	if (!open || !link) return <span>{children}</span>;
	return <button type="button" className="mat-src" onClick={() => open(link.file, link.page)}>{children}</button>;
}

/** The line in a lesson that says which file the tutor looked in. */
export function OpenedMaterialRow({ part }: ArtifactPartProps) {
	const open = useContext(OpenMaterial);
	const { file, name, from, to } = ((part as LhViewPart).result?.details ?? part.output ?? {}) as { file?: string; name?: string; from?: number; to?: number };
	if (!file || !name || !from || !to) return null;
	const pages = from === to ? `page ${from}` : `pages ${from}–${to}`;
	return <p className="mat-opened"><FileTextIcon aria-hidden />Your tutor opened{" "}
		{open ? <button type="button" className="mat-link" onClick={() => open(file, from, name)}>{name}</button> : name}, {pages}</p>;
}
