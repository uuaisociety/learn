import { renderOpenPdfPage } from "../agent/subagents/headless.ts";
import { documentToMarkdown } from "../agent/subagents/pdf-markdown.ts";
import { openPdfBytes } from "../agent/subagents/pdf-ops.ts";
import { learnerImageFromBytes } from "../agent/tools/learner-image.ts";
import type { ImageSnapshot } from "../core/contracts.ts";
import type { Conversion, HostedPage, Keep } from "./pdf.ts";
import { drawsFigure } from "./pdf-figure.ts";

/** Runs in a worker (./pdf-worker.ts). Everyone's lessons share the server's own thread. */
export async function convertPdf(bytes: Uint8Array, maxPages: number, signal: AbortSignal, keep: Keep, onPage?: (page: number, of: number) => void): Promise<Conversion> {
	let opened: Awaited<ReturnType<typeof openPdfBytes>> | undefined;
	async function picture(page: Parameters<typeof renderOpenPdfPage>[0], fitLongSide: number): Promise<ImageSnapshot> {
		const png = await renderOpenPdfPage(page, { fitLongSide }, signal);
		try {
			const { data, mimeType, width, height } = await learnerImageFromBytes(png, "upload", signal);
			return { data, mimeType, width, height };
		} finally { png.fill(0); }
	}
	try {
		opened = await openPdfBytes(bytes, signal);
		const { doc } = opened;
		if (doc.numPages > maxPages) return { kind: "too-long" };
		const pages: HostedPage[] = [];
		const scanNumbers: number[] = [];
		let textPages = 0, figures = 0;
		for (let number = 1; number <= doc.numPages; number++) {
			signal.throwIfAborted();
			onPage?.(number, doc.numPages);
			const page = await doc.getPage(number);
			try {
				const [parsed] = await documentToMarkdown(doc, [number], signal);
				// A page without text may still hold outlined letters, so any curve counts there.
				const figure = parsed?.kind === "image-only" || await drawsFigure(page, signal, parsed?.kind === "text" ? undefined : 1);
				if (parsed?.kind === "text") {
					textPages++;
					const image = figure && ++figures <= keep.figures ? await picture(page, 1200) : undefined;
					const markdown = parsed.markdown + (!figure ? "" : image ? "\n\n[Figure on this page]" : "\n\n[Figure on this page, not shown]");
					pages.push({ kind: "text", number, markdown, figure, ...(image && { image }) });
				} else if (!figure) {
					pages.push({ kind: "empty", number });
				} else if (scanNumbers.push(number) > keep.scans) {
					pages.push({ kind: "omitted", number });
				} else pages.push({ kind: "scan", number, image: await picture(page, 1600) });
			} finally { page.cleanup(); }
		}
		const scannedPages = scanNumbers.length;
		if (!textPages && !scannedPages) return { kind: "blank" };
		return { kind: "converted", pages, summary: {
			textPages, scannedPages, scanNumbers, pagesLeftOut: Math.max(0, scannedPages - keep.scans),
		} };
	} catch (error) {
		if (error instanceof Error && error.name === "PasswordException") return { kind: "password" };
		return { kind: "damaged" };
	} finally {
		await opened?.task.destroy().catch(() => {});
		signal.throwIfAborted();
	}
}
