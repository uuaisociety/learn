import { parentPort } from "node:worker_threads";
import { convertPdf } from "./pdf-convert.ts";
import type { Keep, PageNote } from "./pdf.ts";

// The caller stops the thread when a file takes too long, so nothing aborts here.
const never = new AbortController().signal;
parentPort!.on("message", async ({ bytes, maxPages, keep }: { bytes: Uint8Array; maxPages: number; keep: Keep }) => {
	parentPort!.postMessage(await convertPdf(bytes, maxPages, never, keep, (page, of) => parentPort!.postMessage({ page, of } satisfies PageNote)));
});
