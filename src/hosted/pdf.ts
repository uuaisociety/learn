import { MAX_SCAN_PAGES, type PdfSummary } from "../../lib/hosted-upload.ts";
import { renderOpenPdfPage } from "../agent/subagents/headless.ts";
import { documentToMarkdown } from "../agent/subagents/pdf-markdown.ts";
import { openPdfBytes } from "../agent/subagents/pdf-ops.ts";
import { learnerImageFromBytes } from "../agent/tools/learner-image.ts";
import type { ImageSnapshot } from "../core/contracts.ts";
import { drawsFigure } from "./pdf-figure.ts";

export type HostedPage =
	| { number: number; kind: "text"; markdown: string; figure: boolean }
	| { number: number; kind: "scan"; image: ImageSnapshot }
	| { number: number; kind: "transcribed"; markdown: string }
	| { number: number; kind: "empty" | "omitted" };

export interface PdfUpload extends PdfSummary {
	id: string;
	name: string;
	chatId: string;
	pages: number;
	// Only unresolved uploads carry page data. Never concatenate untrusted
	// Markdown and then try to recover page boundaries from its contents.
	reading?: HostedPage[];
	markdown?: string;
	skipped?: boolean;
}

export function pageMarkdown(pages: HostedPage[], skip = false) {
	return pages.flatMap(page => {
		if (page.kind === "text") return [`--- Page ${page.number} ---\n\n${page.markdown}`];
		if (!skip && page.kind === "transcribed") return [`--- Page ${page.number} (scanned) ---\n\n${page.markdown}`];
		return [];
	}).join("\n\n");
}

type Conversion = { kind: "converted"; pages: HostedPage[]; summary: PdfSummary }
	| { kind: "password" | "damaged" | "blank" | "too-long" };

export async function hostedPdf(bytes: Uint8Array, maxPages: number, signal: AbortSignal): Promise<Conversion> {
	let opened: Awaited<ReturnType<typeof openPdfBytes>> | undefined;
	try {
		opened = await openPdfBytes(bytes, signal);
		const { doc } = opened;
		if (doc.numPages > maxPages) return { kind: "too-long" };
		const pages: HostedPage[] = [];
		const scanNumbers: number[] = [];
		let textPages = 0;
		for (let number = 1; number <= doc.numPages; number++) {
			signal.throwIfAborted();
			const page = await doc.getPage(number);
			try {
				const [parsed] = await documentToMarkdown(doc, [number], signal);
				// A page without text may still hold outlined letters, so any curve counts there.
				const figure = parsed?.kind === "image-only" || await drawsFigure(page, signal, parsed?.kind === "text" ? undefined : 1);
				if (parsed?.kind === "text") {
					textPages++;
					const markdown = parsed.markdown + (figure ? "\n\n[Figure on this page, not shown]" : "");
					pages.push({ kind: "text", number, markdown, figure });
				} else if (!figure) {
					pages.push({ kind: "empty", number });
				} else if (scanNumbers.push(number) > MAX_SCAN_PAGES) {
					pages.push({ kind: "omitted", number });
				} else {
					const png = await renderOpenPdfPage(page, { fitLongSide: 1600 }, signal);
					try {
						const { data, mimeType, width, height } = await learnerImageFromBytes(png, "upload", signal);
						pages.push({ kind: "scan", number, image: { data, mimeType, width, height } });
					} finally { png.fill(0); }
				}
			} finally { page.cleanup(); }
		}
		const scannedPages = scanNumbers.length;
		if (!textPages && !scannedPages) return { kind: "blank" };
		return { kind: "converted", pages, summary: {
			textPages, scannedPages, scanNumbers, pagesLeftOut: Math.max(0, scannedPages - MAX_SCAN_PAGES),
		} };
	} catch (error) {
		if (error instanceof Error && error.name === "PasswordException") return { kind: "password" };
		return { kind: "damaged" };
	} finally {
		await opened?.task.destroy().catch(() => {});
		signal.throwIfAborted();
	}
}
