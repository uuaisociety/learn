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
import { memo, createContext, useContext, useRef, useSyncExternalStore } from "react";
import { FileTextIcon, LoaderCircleIcon, PaperclipIcon, XIcon } from "lucide-react";
import type { LhMessage } from "@/src/core";
import { UPLOAD_SEPARATOR } from "@/lib/hosted-upload";
import { PathText } from "@/components/file-path-chip";
import { Hint } from "@/components/ui/hint";

export interface ReadyUpload { id: string; name: string }

export interface UploadSource {
	upload(chatId: string, file: File, signal?: AbortSignal): Promise<ReadyUpload>;
}

export const ACCEPTED_UPLOADS = ".pdf,.txt,.md,.markdown,image/png,image/jpeg,image/webp,image/gif";

/** Browsers often send no type for Markdown; the server accepts by type only. */
export function typedFile(file: File): File {
	const lower = file.name.toLowerCase();
	const type = lower.endsWith(".pdf") ? "application/pdf"
		: lower.endsWith(".md") || lower.endsWith(".markdown") ? "text/markdown"
			: lower.endsWith(".txt") ? "text/plain" : file.type;
	return type === file.type ? file : new File([file], file.name, { type });
}

export function uploadFailure(status: number): string {
	if (status === 413) return "That file is too large. The limit is 25 MB, and 300 pages for a PDF.";
	if (status === 415) return "That file type isn't supported. Upload a PDF, an image, or a .txt or .md file.";
	if (status === 400) return "That file couldn't be read. Check that it isn't empty or damaged.";
	if (status === 503) return "Uploads aren't available right now. Try again in a minute.";
	return "The upload didn't work. Try again.";
}

class UploadFailure extends Error {}

export const networkUploads: UploadSource = {
	async upload(chatId, file, signal) {
		const form = new FormData();
		form.append("file", typedFile(file));
		const response = await fetch(`/api/hosted/sessions/${encodeURIComponent(chatId)}/uploads`, { method: "POST", body: form, signal });
		const body = await response.json().catch(() => null) as { id?: unknown; name?: unknown } | null;
		if (response.status !== 201 || typeof body?.id !== "string") throw new UploadFailure(uploadFailure(response.status));
		return { id: body.id, name: typeof body.name === "string" ? body.name : file.name };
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

type Status = { state: "idle" } | { state: "uploading"; name: string } | { state: "failed"; message: string };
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

export function discardUploads(chatId: string) {
	transfers.get(chatId)?.abort();
	transfers.delete(chatId);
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
		setStatus(chatId, { state: "uploading", name: file.name });
		try {
			const ready = await source.upload(chatId, file, next.signal);
			if (next.signal.aborted) return;
			setPendingUpload(chatId, ready);
			setStatus(chatId, idle);
		} catch (error) {
			if (next.signal.aborted) return;
			setStatus(chatId, { state: "failed", message: error instanceof UploadFailure ? error.message : uploadFailure(0) });
		} finally {
			if (transfers.get(chatId) === next) transfers.delete(chatId);
		}
	};
	const uploading = status.state === "uploading";
	return <>
		<input ref={input} type="file" accept={ACCEPTED_UPLOADS} hidden data-testid="upload-input"
			onChange={event => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ""; void pick(file); }} />
		<Hint label="Upload a file (PDF, image, or text)" side="top">
			<button type="button" data-testid="upload-button" aria-label="Upload a file" disabled={uploading}
				onClick={() => input.current?.click()}
				className="flex size-10 shrink-0 items-center justify-center rounded-[10px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-60">
				{uploading ? <LoaderCircleIcon className="size-4 animate-spin motion-reduce:animate-none" aria-hidden /> : <PaperclipIcon className="size-4" aria-hidden />}
			</button>
		</Hint>
	</>;
}

/** Above the composer row: the file waiting for the next message, or what went wrong. */
export function HostedUploadStrip({ chatId }: { chatId: string }) {
	const ready = usePendingUpload(chatId);
	const status = useStatus(chatId);
	const announcement = status.state === "uploading" ? `Reading ${status.name}.`
		: status.state === "failed" ? status.message
			: ready ? `${ready.name} is read and will go with your next message. The original file has been deleted.` : "";
	return <>
		<span role="status" className="sr-only">{announcement}</span>
		{status.state === "uploading" && <p className="px-2 pt-1 text-xs text-muted-foreground">Reading {status.name}…</p>}
		{status.state === "failed" && <p className="px-2 pt-1 text-xs text-destructive">{status.message}</p>}
		{ready && status.state !== "uploading" && <div data-testid="upload-ready" className="mx-2 mt-1 flex min-w-0 items-center gap-2 rounded-lg border border-border bg-card px-2.5 py-1.5 text-xs">
			<FileTextIcon className="size-3.5 shrink-0 text-primary" aria-hidden />
			<span className="min-w-0 truncate font-medium">{ready.name}</span>
			<span className="min-w-0 truncate text-muted-foreground">Read and ready. The original file has been deleted.</span>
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
