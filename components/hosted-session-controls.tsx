"use client";

/**
 * Hosted session controls (plan §3.2 "Session expiry", §8.1): the countdown, the
 * Keep pin and per-session export, in the session top bar (one seam in
 * components/chat.tsx). Sessions are deleted after the policy's days without
 * activity; the countdown shows from the policy's warning day (day 23 of 30),
 * which the server sends as `warnAt`. Keep is always offered. Export sits right
 * next to the countdown.
 *
 * The data comes from a source (context) so the tutorial can show the same
 * controls over its scripted session without touching the student's records.
 */
import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { DownloadIcon, PinIcon, TimerIcon } from "lucide-react";
import { Hint } from "@/components/ui/hint";
import { useServerEvent, useServerResync } from "@/components/server-events";
import { cn } from "@/lib/utils";

export interface SessionKeep {
	pinned: boolean;
	/** ISO deadline; null while pinned or before the app has a policy. */
	expiresAt: string | null;
	/** ISO time the countdown starts showing; null when expiresAt is. */
	warnAt: string | null;
}

export interface SessionKeepSource {
	read(chatId: string, signal?: AbortSignal): Promise<SessionKeep | null>;
	setPinned(chatId: string, pinned: boolean): Promise<SessionKeep>;
	exportSession(chatId: string): void;
}

const DAY = 86_400_000;

function keepOf(value: unknown): SessionKeep | null {
	if (!value || typeof value !== "object") return null;
	const { pinned, expiresAt, warnAt } = value as { pinned?: unknown; expiresAt?: unknown; warnAt?: unknown };
	if (typeof pinned !== "boolean") return null;
	return { pinned, expiresAt: typeof expiresAt === "string" ? expiresAt : null, warnAt: typeof warnAt === "string" ? warnAt : null };
}

/** The student's own session, through the hosted routes. */
export const networkSessionKeep: SessionKeepSource = {
	async read(chatId, signal) {
		const response = await fetch("/api/chats", { cache: "no-store", signal });
		if (!response.ok) return null;
		const body = await response.json() as { chats?: { id?: unknown }[] };
		return keepOf(body.chats?.find(chat => chat.id === chatId));
	},
	async setPinned(chatId, pinned) {
		const response = await fetch(`/api/hosted/sessions/${encodeURIComponent(chatId)}/pin`, {
			method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pinned }),
		});
		const keep = response.ok ? keepOf(await response.json().catch(() => null)) : null;
		if (!keep) throw new Error("The session could not be updated. Try again.");
		return keep;
	},
	exportSession(chatId) {
		// The existing per-session Markdown export; the route names the file.
		const a = document.createElement("a");
		a.href = `/api/chats/${encodeURIComponent(chatId)}/markdown`;
		a.download = "";
		document.body.appendChild(a);
		a.click();
		a.remove();
	},
};

export const SessionKeepContext = createContext<SessionKeepSource>(networkSessionKeep);

/** Whole days left, rounded up; null when no countdown applies yet. */
export function countdownDays(keep: SessionKeep | null, now = Date.now()): number | null {
	if (!keep || keep.pinned || !keep.expiresAt || !keep.warnAt || now < Date.parse(keep.warnAt)) return null;
	return Math.max(0, Math.ceil((Date.parse(keep.expiresAt) - now) / DAY));
}

export function countdownText(days: number): string {
	return days <= 0 ? "Deletes today" : days === 1 ? "Deletes in 1 day" : `Deletes in ${days} days`;
}

const CHIP = "lh-no-drag flex min-h-6 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-medium uppercase tracking-wide transition-colors focus-visible:outline-2 focus-visible:outline-ring";

export function HostedSessionControls({ chatId }: { chatId: string }) {
	const source = useContext(SessionKeepContext);
	const [keep, setKeep] = useState<SessionKeep | null>(null);
	const [busy, setBusy] = useState(false);
	const [notice, setNotice] = useState("");
	const reads = useRef<AbortController | null>(null);
	const refresh = useCallback(() => {
		reads.current?.abort();
		const controller = new AbortController();
		reads.current = controller;
		source.read(chatId, controller.signal).then(next => { if (!controller.signal.aborted && next) setKeep(next); }, () => {});
	}, [chatId, source]);
	useEffect(() => { refresh(); return () => reads.current?.abort(); }, [refresh]);
	useServerEvent("chats-changed", refresh);
	useServerResync(refresh);

	const toggle = async () => {
		if (!keep || busy) return;
		setBusy(true);
		setNotice("");
		try {
			const next = await source.setPinned(chatId, !keep.pinned);
			// A reconnect read started before this confirmation may still be in flight.
			reads.current?.abort();
			setKeep(next);
			setNotice(next.pinned ? "Kept. This session will not be deleted." : "No longer kept. It will be deleted after a while without activity.");
		} catch {
			setNotice("The session could not be updated. Try again.");
		} finally { setBusy(false); }
	};

	if (!keep) return null;
	const days = countdownDays(keep);
	return <div data-testid="session-keep" className="flex shrink-0 items-center gap-1.5">
		{days !== null && <span data-testid="session-countdown" className="flex shrink-0 items-center gap-1 text-xs font-medium uppercase tracking-wide text-warning">
			<TimerIcon className="size-3.5" aria-hidden />
			{/* Phones: just "5 days"; the full words stay for screen readers. */}
			<span className="max-sm:sr-only">{countdownText(days)}</span>
			<span aria-hidden="true" className="sm:hidden">{days <= 0 ? "Today" : days === 1 ? "1 day" : `${days} days`}</span>
		</span>}
		<Hint label={keep.pinned ? "Kept: this session won't be deleted. Click to stop keeping it" : "Keep this session, so it isn't deleted after a while without activity"} side="bottom">
			<button type="button" data-testid="session-pin" aria-pressed={keep.pinned} disabled={busy} onClick={() => void toggle()}
				className={cn(CHIP, keep.pinned ? "border-border bg-accent text-foreground" : "border-border/80 text-muted-foreground hover:border-border hover:text-foreground")}>
				<PinIcon className={cn("size-3.5", keep.pinned && "text-primary")} aria-hidden />
				<span className="max-sm:sr-only">{keep.pinned ? "Kept" : "Keep"}</span>
			</button>
		</Hint>
		<Hint label="Export this session as Markdown" side="bottom">
			<button type="button" data-testid="session-export" onClick={() => source.exportSession(chatId)}
				className={cn(CHIP, "border-border/80 text-muted-foreground hover:border-border hover:text-foreground")}>
				<DownloadIcon className="size-3.5" aria-hidden />
				<span className="max-sm:sr-only">Export</span>
			</button>
		</Hint>
		<span role="status" className="sr-only">{notice}</span>
	</div>;
}
