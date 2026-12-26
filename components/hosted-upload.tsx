"use client";

/**
 * Hosted uploads (plan §3.1, decided): the student attaches one file to their
 * next message. The app parses it at once (PDF → Markdown, image → processed
 * snapshot, text as is) and deletes the raw file; only the readable form is
 * kept, with the session. The paperclip replaces the desktop file-path button
 * in the session composer (components/composer.tsx `attach`), and the next
 * text turn carries the upload's id (components/chat.tsx prepareText).
 *
 * The transfer goes through a source (context) so the tutorial can show the
 * same control over a local demonstration that sends nothing.
 */
import { memo, createContext, useContext, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { FileTextIcon, LoaderCircleIcon, PaperclipIcon, XIcon } from "lucide-react";
import type { LhMessage } from "@/src/core";
import { MAX_SCAN_PAGES, SCAN_PAGE_COST_USD, UPLOAD_SEPARATOR, type PdfSummary } from "@/lib/hosted-upload";
import { hostedError } from "@/lib/hosted-errors";
import { postFile, progressText, type FileProgress } from "@/components/hosted/post-file";
import { ProgressBar } from "@/components/hosted/progress-bar";
import { readUsage } from "@/components/hosted/sidebar-tools";
import { AddMaterialsDialog } from "@/components/hosted/materials";
import { coursesCall } from "@/components/hosted/materials-store";
import type { SessionMaterials } from "@/lib/hosted-materials";
import { PathText } from "@/components/file-path-chip";
import { Hint } from "@/components/ui/hint";

export interface ReadyUpload { id: string; name: string; omitted?: number[] }
type ScannedUpload = ReadyUpload & PdfSummary;
type ScanAction = "transcribe" | "skip";

export interface UploadSource {
	upload(chatId: string, file: File, signal?: AbortSignal, onProgress?: (progress: FileProgress) => void): Promise<ReadyUpload | ScannedUpload>;
	resolveScans?(chatId: string, id: string, action: ScanAction, signal: AbortSignal): Promise<void>;
}

export const ACCEPTED_UPLOADS = ".pdf,.txt,.md,.markdown,image/png,image/jpeg,image/webp,image/gif";

/** Files taken out of a .zip have no type. */
const IMAGE_TYPES: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif" };
/** Browsers often send no type for Markdown; the server accepts by type only. */
export function typedFile(file: File): File {
	const lower = file.name.toLowerCase();
	const type = lower.endsWith(".pdf") ? "application/pdf"
		: lower.endsWith(".md") || lower.endsWith(".markdown") ? "text/markdown"
			: lower.endsWith(".txt") ? "text/plain" : file.type || IMAGE_TYPES[lower.slice(lower.lastIndexOf(".") + 1)] || "";
	return type === file.type ? file : new File([file], file.name, { type });
}

export function uploadFailure(status: number, error?: unknown): string {
	if (error === "password") return "This PDF is password-protected. Remove the password and upload it again.";
	if (error === "damaged") return "This file is damaged or isn't a PDF.";
	if (error === "blank") return "This PDF is blank.";
	if (error === "empty") return "This file is empty.";
	if (error === "too-long") return "This PDF has too many pages. The limit is 300 pages.";
	if (error === "slow") return "The upload took too long. Try a faster connection or a smaller file.";
	if (status === 408) return "Reading this file took too long. Try a smaller file.";
	if (status === 423) return hostedError("uuais_locked").message;
	if (typeof error === "object" && error && "code" in error && typeof error.code === "string") return hostedError(error.code).message;
	if (status === 413) return "That file is too large. The limit is 25 MB.";
	if (status === 415) return "That file type isn't supported. Upload a PDF, an image, or a .txt or .md file.";
	if (status === 400) return "We couldn't read this file. Try another copy.";
	if (status === 503) return "Uploads aren't available right now. Try again in a minute.";
	return status ? "The upload didn't work. Try again." : "The upload stopped. Check your connection and try again.";
}

class UploadFailure extends Error {
	constructor(message: string, readonly completed = 0) { super(message); }
}

export const networkUploads: UploadSource = {
	async upload(chatId, file, signal, onProgress = () => {}) {
		const form = new FormData();
		form.append("file", typedFile(file));
		const { status, body } = await postFile(`/api/hosted/sessions/${encodeURIComponent(chatId)}/uploads`, form, onProgress, signal);
		if (status !== 201 || typeof body?.id !== "string") throw new UploadFailure(uploadFailure(status || 500, body?.error));
		const ready = { id: body.id, name: typeof body.name === "string" ? body.name : file.name };
		const { textPages, scannedPages, scanNumbers, pagesLeftOut } = body;
		return scannedPages ? { ...ready, textPages, scannedPages, scanNumbers, pagesLeftOut } : ready;
	},
	async resolveScans(chatId, id, action, signal) {
		const response = await fetch(`/api/hosted/sessions/${encodeURIComponent(chatId)}/uploads/${encodeURIComponent(id)}/${action}`, { method: "POST", signal });
		if (response.ok) return;
		const body = await response.json().catch(() => null);
		const error = response.status === 423 ? "uuais_locked" : response.status === 401 ? "uuais_unauthenticated"
			: typeof body?.error === "string" ? body.error : body?.error?.code;
		throw new UploadFailure(hostedError(typeof error === "string" ? error : "").message, body?.completed);
	},
};

export const UploadContext = createContext<UploadSource>(networkUploads);

// ── The attachment waiting for the next message, per session ─────────────────

const pending = new Map<string, ReadyUpload>();
const listeners = new Set<() => void>();
const changed = () => { for (const listener of [...listeners]) listener(); };
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

export function pendingUpload(chatId: string): ReadyUpload | undefined { return pending.get(chatId); }
export function setPendingUpload(chatId: string, upload: ReadyUpload | undefined) {
	if (upload) pending.set(chatId, upload); else pending.delete(chatId);
	changed();
}
/** Clear only the upload that was sent, never one attached since. */
export function clearSentUpload(chatId: string, id: string) {
	if (pending.get(chatId)?.id === id) setPendingUpload(chatId, undefined);
}

function usePendingUpload(chatId: string) {
	return useSyncExternalStore(subscribe, () => pending.get(chatId), () => undefined);
}

// ── The composer pieces ───────────────────────────────────────────────────────

type ScanStatus = { state: "scans"; file: ScannedUpload; busy?: ScanAction; failure?: { message: string; action: ScanAction; completed: number } };
type Status = ScanStatus | { state: "idle" } | { state: "uploading"; name: string; size: number; progress?: FileProgress } | { state: "failed"; message: string };
const statusStore = new Map<string, Status>();
const idle: Status = { state: "idle" };
function setStatus(chatId: string, status: Status) {
	if (status.state === "idle") statusStore.delete(chatId); else statusStore.set(chatId, status);
	changed();
}
function useStatus(chatId: string) {
	return useSyncExternalStore(subscribe, () => statusStore.get(chatId) ?? idle, () => idle);
}

const transfers = new Map<string, AbortController>();
/** The chosen file, by session, so it can also go to the course's materials. */
const originals = new Map<string, File>();

export function discardUploads(chatId: string) {
	transfers.get(chatId)?.abort();
	transfers.delete(chatId);
	originals.delete(chatId);
	statusStore.delete(chatId);
	setPendingUpload(chatId, undefined);
}

export function HostedUploadButton({ chatId }: { chatId: string }) {
	const source = useContext(UploadContext);
	const input = useRef<HTMLInputElement>(null);
	const status = useStatus(chatId);
	const pick = async (file: File | undefined) => {
		if (!file) return;
		transfers.get(chatId)?.abort();
		const next = new AbortController();
		transfers.set(chatId, next);
		const uploading = { state: "uploading", name: file.name, size: file.size } as const;
		setStatus(chatId, uploading);
		try {
			const ready = await source.upload(chatId, file, next.signal, progress => { if (!next.signal.aborted) setStatus(chatId, { ...uploading, progress }); });
			if (next.signal.aborted) return;
			originals.set(chatId, file); // together with what the row shows
			if ("scannedPages" in ready) {
				setPendingUpload(chatId, undefined);
				setStatus(chatId, { state: "scans", file: ready });
			} else {
				setPendingUpload(chatId, ready);
				setStatus(chatId, idle);
			}
		} catch (error) {
			if (next.signal.aborted) return;
			setStatus(chatId, { state: "failed", message: error instanceof UploadFailure ? error.message : uploadFailure(0) });
		} finally {
			if (transfers.get(chatId) === next) transfers.delete(chatId);
		}
	};
	const uploading = status.state === "uploading" || (status.state === "scans" && !status.failure);
	return <>
		<input ref={input} type="file" accept={ACCEPTED_UPLOADS} hidden data-testid="upload-input"
			onChange={event => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ""; void pick(file); }} />
		<Hint label="Upload a file (PDF, image, or text)" side="top">
			<button type="button" data-testid="upload-button" aria-label="Upload a file" disabled={uploading}
				onClick={() => input.current?.click()}
				className="flex size-10 shrink-0 items-center justify-center rounded-[10px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-60">
				{status.state === "uploading" ? <LoaderCircleIcon className="size-4 animate-spin motion-reduce:animate-none" aria-hidden /> : <PaperclipIcon className="size-4" aria-hidden />}
			</button>
		</Hint>
	</>;
}

function omittedPages(numbers: number[]) {
	const ranges: string[] = [];
	for (let i = 0; i < numbers.length; i++) {
		const start = numbers[i]!;
		while (numbers[i + 1] === numbers[i]! + 1) i++;
		ranges.push(start === numbers[i] ? String(start) : `${start}–${numbers[i]}`);
	}
	return `${numbers.length === 1 ? "Page" : "Pages"} ${ranges.join(", ")} ${numbers.length === 1 ? "is" : "are"} not included.`;
}

function ScanStrip({ chatId, status }: { chatId: string; status: ScanStatus }) {
	const source = useContext(UploadContext);
	const { file, busy, failure } = status;
	const [limit, setLimit] = useState<number | null>(null);
	useEffect(() => {
		const controller = new AbortController();
		void readUsage(controller.signal).then(usage => {
			if (!controller.signal.aborted && usage.kind === "ok" && usage.source === "uuais" && (!usage.reset || usage.reset === "weekly") && usage.limitUsd && usage.limitUsd > 0)
				setLimit(usage.limitUsd);
		}, () => {});
		return () => controller.abort();
	}, []);
	const count = file.scannedPages - file.pagesLeftOut;
	const share = limit && count * SCAN_PAGE_COST_USD * 100 / limit;
	const estimate = share && (share < 1 ? "less than 1%" : `about ${Math.round(share)}%`);
	async function resolve(action: ScanAction) {
		if (transfers.has(chatId) || !source.resolveScans) return;
		const controller = new AbortController();
		transfers.set(chatId, controller);
		setStatus(chatId, { state: "scans", file, busy: action });
		try {
			await source.resolveScans(chatId, file.id, action, controller.signal);
			if (controller.signal.aborted) return;
			const skip = action === "skip";
			const omitted = skip ? file.scanNumbers : file.scanNumbers.slice(count);
			if (!skip || file.textPages) setPendingUpload(chatId, { id: file.id, name: file.name, omitted });
			setStatus(chatId, idle);
		} catch (error) {
			if (controller.signal.aborted) return;
			const problem = error instanceof UploadFailure ? error : new UploadFailure(uploadFailure(0));
			setStatus(chatId, { state: "scans", file, failure: { action, message: problem.message, completed: problem.completed } });
		} finally {
			if (transfers.get(chatId) === controller) transfers.delete(chatId);
		}
	}
	return <div className="mx-2 mt-1 space-y-1 rounded-lg border border-border bg-card px-2.5 py-1.5 text-xs">
		<div role="status" className="break-words">
			{file.name}: {file.scannedPages} scanned {file.scannedPages === 1 ? "page" : "pages"}.{" "}
			{file.pagesLeftOut > 0 && <>Only the first {MAX_SCAN_PAGES} scanned pages can be read. {omittedPages(file.scanNumbers.slice(count))} </>}
			{busy === "transcribe" ? "Reading pages. " : busy === "skip" ? "Skipping scanned pages. "
				: failure ? <>{failure.completed > 0 && `Read ${failure.completed} of ${count} scanned pages. `}{failure.message} </>
					: estimate && <>Reading {count === 1 ? "it" : "them"} uses {estimate} of this week&apos;s allowance. </>}
			This file isn&apos;t attached yet.
		</div>
		{!busy && <div className="flex items-center gap-3 font-medium">
			<button type="button" className="text-primary underline" onClick={() => void resolve(failure?.action ?? "transcribe")}>{failure ? "Try again" : "Read pages"}</button>
			{failure?.action !== "skip" && <button type="button" className="underline" onClick={() => void resolve("skip")}>Skip</button>}
		</div>}
	</div>;
}

/** Attached files go with one message. A file about the course can be kept for all its lessons. */
function KeepForCourse({ chatId, file }: { chatId: string; file: File }) {
	const [course, setCourse] = useState(false);
	const [open, setOpen] = useState(false);
	useEffect(() => {
		let live = true;
		coursesCall<Partial<SessionMaterials>>("sessionMaterials", { sessionId: chatId }).then(found => { if (live) setCourse(!!found.ref); }, () => {});
		return () => { live = false; };
	}, [chatId]);
	if (!course) return null;
	return <>
		<button type="button" onClick={() => setOpen(true)} className="shrink-0 font-medium underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-ring">Save to course materials</button>
		{open && <AddMaterialsDialog chatId={chatId} files={[file]} onClose={() => setOpen(false)} onDone={() => setOpen(false)} />}
	</>;
}

function Uploading({ name, size, progress }: { name: string; size: number; progress?: FileProgress }) {
	const { text, share } = progress ? progressText(progress, size) : { text: "Reading" };
	return <div data-testid="upload-progress" className="px-2 pt-1 text-xs text-muted-foreground">
		<p className="flex justify-between gap-3"><span className="min-w-0 truncate">{name}</span><span className="shrink-0 tabular-nums">{text}</span></p>
		<ProgressBar share={share} />
	</div>;
}

/** Above the composer row: the file waiting for the next message, or what went wrong. */
export function HostedUploadStrip({ chatId }: { chatId: string }) {
	const ready = usePendingUpload(chatId);
	const status = useStatus(chatId);
	const network = useContext(UploadContext) === networkUploads;
	const original = originals.get(chatId);
	const announcement = status.state === "uploading" ? `Reading ${status.name}.`
		: status.state === "failed" ? status.message
			: ready ? `${ready.name} is read and will go with your next message. We don't keep the original file.` : "";
	return <>
		<span role="status" className="sr-only">{announcement}</span>
		{status.state === "scans" && <ScanStrip key={status.file.id} chatId={chatId} status={status} />}
		{status.state === "uploading" && <Uploading {...status} />}
		{status.state === "failed" && <p className="px-2 pt-1 text-xs text-destructive">{status.message}</p>}
		{!!ready?.omitted?.length && <p role="status" className="px-2 pt-1 text-xs">{omittedPages(ready.omitted)}</p>}
		{ready && status.state !== "uploading" && <div data-testid="upload-ready" className="mx-2 mt-1 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-border bg-card px-2.5 py-1.5 text-xs">
			<FileTextIcon className="size-3.5 shrink-0 text-primary" aria-hidden />
			<span className="min-w-0 truncate font-medium">{ready.name}</span>
			<span className="min-w-0 truncate text-muted-foreground">Read and ready. We don&apos;t keep the original file.</span>
			{network && original && <KeepForCourse key={ready.id} chatId={chatId} file={original} />}
			<button type="button" aria-label={`Remove ${ready.name}`} onClick={() => setPendingUpload(chatId, undefined)}
				className="ml-auto flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring">
				<XIcon className="size-3.5" aria-hidden />
			</button>
		</div>}
	</>;
}

// Older messages carry only the prompt suffix. Match the exact final JSON
// string so a quoted marker, malformed suffix or trailing prose stays visible.
function attachmentText(text: string, upload: LhMessage["lhUpload"]): { text: string; name: string; pages?: number } | null {
	const at = text.lastIndexOf(UPLOAD_SEPARATOR);
	if (at < 0) return null;
	if (upload) return { text: text.slice(0, at), ...upload };
	const encoded = text.slice(at + UPLOAD_SEPARATOR.length);
	if (!encoded.startsWith('"') || !encoded.endsWith('"')) return null;
	try {
		const source: unknown = JSON.parse(encoded);
		if (typeof source !== "string") return null;
		return { text: text.slice(0, at), name: source.startsWith("--- Page ") ? "PDF attachment" : "Attachment" };
	} catch { return null; }
}

export const HostedLearnerText = memo(function HostedLearnerText({ text, upload }: { text: string; upload?: LhMessage["lhUpload"] }) {
	const attachment = attachmentText(text, upload);
	if (!attachment) return <PathText text={text} />;
	return <>
		<PathText text={attachment.text} />
		<span className="mt-1 flex w-fit max-w-full items-center gap-1.5 rounded-md border bg-muted/50 px-2 py-1 text-xs">
			<FileTextIcon className="size-3.5 shrink-0" aria-hidden />
			<span className="truncate" title={attachment.name}>{attachment.name}</span>
			{attachment.pages && <span className="shrink-0 text-muted-foreground">{attachment.pages} {attachment.pages === 1 ? "page" : "pages"}</span>}
		</span>
	</>;
});
