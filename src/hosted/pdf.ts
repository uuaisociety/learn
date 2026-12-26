import path from "node:path";
import { Worker } from "node:worker_threads";
import { MAX_SCAN_PAGES, type PdfSummary } from "../../lib/hosted-upload.ts";
import type { ImageSnapshot } from "../core/contracts.ts";

export type HostedPage =
	| { number: number; kind: "text"; markdown: string; figure: boolean; image?: ImageSnapshot }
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

export type Conversion = { kind: "converted"; pages: HostedPage[]; summary: PdfSummary }
	| { kind: "password" | "damaged" | "blank" | "too-long" };
/** What the thread says before each page. */
export interface PageNote { page: number; of: number }
/** Pictures to keep: of pages without text, and of text pages with a figure. */
export interface Keep { scans: number; figures: number }
const ATTACHMENT: Keep = { scans: MAX_SCAN_PAGES, figures: 0 };

/** Three files at once for the whole server, each in a thread of its own. A
 * thread is stopped for good when its file takes too long or too much memory. */
const LANES = 3;
const pool = (globalThis as typeof globalThis & { __uuaisPdf?: { idle: { worker: Worker; forget: () => void }[]; active: number; waiting: (() => void)[] } }).__uuaisPdf ??= { idle: [], active: 0, waiting: [] };

function startWorker() {
	// A path, not a URL import: Next must not bundle it. The hosted image has the sources.
	return new Worker(path.join(process.cwd(), "src/hosted/pdf-worker.ts"), { resourceLimits: { maxOldGenerationSizeMb: 512 } });
}
/** Keep threads warm for the next file of a batch, but not for long. Only our
 * own listeners may be removed: Node keeps some of its own on the worker. */
function park(worker: Worker) {
	worker.unref();
	const forget = () => {
		clearTimeout(timer);
		worker.off("exit", forget).off("error", forget);
		pool.idle = pool.idle.filter(entry => entry.worker !== worker);
	};
	const timer = setTimeout(() => { forget(); void worker.terminate(); }, 20_000).unref();
	worker.once("exit", forget).once("error", forget);
	pool.idle.push({ worker, forget });
}
function takeWorker() {
	const parked = pool.idle.at(-1);
	if (!parked) return startWorker();
	parked.forget();
	parked.worker.ref();
	return parked.worker;
}

async function lane(signal: AbortSignal) {
	while (pool.active >= LANES) {
		let wake!: () => void, stop!: () => void;
		await new Promise<void>((resolve, reject) => {
			wake = resolve;
			stop = () => reject(signal.reason);
			pool.waiting.push(wake);
			signal.addEventListener("abort", stop, { once: true });
		}).finally(() => {
			signal.removeEventListener("abort", stop);
			pool.waiting = pool.waiting.filter(entry => entry !== wake);
		});
	}
	pool.active++;
}

/** Reads a PDF. The bytes move to the thread, so the caller's array is empty afterwards. */
export async function hostedPdf(bytes: Uint8Array, maxPages: number, signal: AbortSignal, keep = ATTACHMENT, onPage?: (page: number, of: number) => void): Promise<Conversion> {
	signal.throwIfAborted();
	await lane(signal);
	try {
		signal.throwIfAborted(); // while it waited
		const worker = takeWorker();
		const own = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength ? bytes : bytes.slice();
		return await new Promise<Conversion>((resolve, reject) => {
			const settle = () => {
				signal.removeEventListener("abort", stop);
				worker.off("error", crashed).off("exit", crashed).off("message", heard);
			};
			// A thread that is going away may still report why. Nobody needs to hear it.
			// The lane is free only when its memory is.
			const end = () => { settle(); worker.on("error", () => {}); return worker.terminate().catch(() => {}); };
			const stop = () => { void end().then(() => reject(signal.reason)); };
			const crashed = () => { void end().then(() => resolve({ kind: "damaged" })); };
			const heard = (message: Conversion | PageNote) => {
				if ("page" in message) return onPage?.(message.page, message.of);
				settle();
				park(worker);
				resolve(message);
			};
			signal.addEventListener("abort", stop, { once: true });
			worker.once("error", crashed).once("exit", crashed).on("message", heard);
			worker.postMessage({ bytes: own, maxPages, keep }, [own.buffer as ArrayBuffer]);
		});
	} finally {
		pool.active--;
		pool.waiting.shift()?.();
	}
}
