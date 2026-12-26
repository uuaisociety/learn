import { redirectForAccess } from "./session-access";

/** Where a file is on its way to the tutor. */
export type FileProgress =
	/** `sent` is a share, 0 to 1. */
	| { stage: "uploading"; sent: number }
	/** All of it has arrived, and the server is still busy with other files. */
	| { stage: "queued" }
	/** Only a PDF has pages to count. */
	| { stage: "reading"; page?: number; of?: number };
export interface FileAnswer { status: number; body: any }
/** Nothing has been sent for this long: the connection is gone, even if the browser hasn't noticed. */
const STALLED_MS = 45_000;

/**
 * Sends one file and says how far it is. fetch can't report what has been sent,
 * so this is an XMLHttpRequest, with what installAccessGuard adds to fetch.
 * The answer comes as lines (src/hosted/upload-progress.ts). Rejects when the
 * connection fails.
 */
export function postFile(path: string, form: FormData, onProgress: (progress: FileProgress) => void, signal?: AbortSignal): Promise<FileAnswer> {
	return new Promise((resolve, reject) => {
		const request = new XMLHttpRequest();
		let stalled: ReturnType<typeof setTimeout> | undefined;
		const watch = () => { clearTimeout(stalled); stalled = setTimeout(() => request.abort(), STALLED_MS); };
		const abort = () => request.abort();
		const end = () => { clearTimeout(stalled); signal?.removeEventListener("abort", abort); };
		const lost = () => { end(); reject(signal?.aborted ? signal.reason : new Error("The connection was lost")); };
		let sent = false, seen = 0, answer: FileAnswer | undefined;
		function read() {
			if (!request.getResponseHeader("content-type")?.startsWith("application/x-ndjson")) return;
			const text = request.responseText;
			for (let end; (end = text.indexOf("\n", seen)) >= 0; seen = end + 1) {
				const line = JSON.parse(text.slice(seen, end)) as { page?: number; of?: number } | FileAnswer;
				if ("status" in line) answer = line; else onProgress({ stage: "reading", ...line });
			}
		}
		request.open("POST", path);
		request.setRequestHeader("accept", "application/x-ndjson");
		const scope = document.body?.dataset.draftScope;
		if (scope) request.setRequestHeader("x-lh-page-scope", scope);
		request.upload.onprogress = event => { watch(); if (event.lengthComputable) onProgress({ stage: "uploading", sent: event.loaded / event.total }); };
		request.upload.onload = () => { clearTimeout(stalled); sent = true; onProgress({ stage: "queued" }); };
		request.onprogress = read;
		request.onload = () => {
			try { read(); } catch { return lost(); }
			end();
			const { status } = request;
			if (status === 401 || status === 423) redirectForAccess(status, request.getResponseHeader("x-uuais-unlock-url"));
			if (answer) return resolve(answer);
			if (status === 200) return lost(); // cut off before the answer
			let body: any = null;
			try { body = JSON.parse(request.responseText); } catch { /* not from the app */ }
			resolve({ status, body: status === 408 && !sent ? { error: "slow" } : body });
		};
		request.onerror = request.onabort = lost;
		if (signal?.aborted) return lost();
		signal?.addEventListener("abort", abort, { once: true });
		watch();
		onProgress({ stage: "uploading", sent: 0 });
		request.send(form);
	});
}

const megabytes = (bytes: number) => (bytes / 1e6).toFixed(1);
/** In words, and as a share when there is one. */
export function progressText(progress: FileProgress, size: number): { text: string; share?: number } {
	if (progress.stage === "uploading") return { text: size < 1e5 ? "Uploading" : `Uploading ${megabytes(progress.sent * size)} of ${megabytes(size)} MB`, share: progress.sent };
	if (progress.stage === "queued") return { text: "Uploaded. Waiting to be read" };
	return progress.page && progress.of ? { text: `Reading page ${progress.page} of ${progress.of}`, share: progress.page / progress.of } : { text: "Reading" };
}
