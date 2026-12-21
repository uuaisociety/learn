"use client";

/**
 * Hosted session expiry and Keep, on each session row in the sidebar (plan §3.2
 * "Session expiry", §8.1). Sessions are deleted after the policy's days without
 * activity; from the policy's warning day (day 23 of 30, sent as `warnAt`) the
 * row turns orange and says how long is left. Keep (the pin route) sits at the
 * row's right edge: always shown on a kept or expiring row, on hover or focus
 * otherwise. Export lives in the row's context menu and, for everything at
 * once, in Settings → Account.
 *
 * The fields ride the hosted `GET /api/chats` summaries (and the tutorial's
 * scripted row), so the sidebar needs no extra request.
 */
import type React from "react";
import { useEffect, useState } from "react";
import { PinIcon, PinOffIcon } from "lucide-react";
import { cn } from "@/lib/utils";

export interface SessionKeep {
	pinned: boolean;
	/** ISO deadline; null while pinned or before the app has a policy. */
	expiresAt: string | null;
	/** ISO time the countdown starts showing; null when expiresAt is. */
	warnAt: string | null;
}

const DAY = 86_400_000;

export function keepOf(value: unknown): SessionKeep | null {
	if (!value || typeof value !== "object") return null;
	const { pinned, expiresAt, warnAt } = value as { pinned?: unknown; expiresAt?: unknown; warnAt?: unknown };
	if (typeof pinned !== "boolean") return null;
	return { pinned, expiresAt: typeof expiresAt === "string" ? expiresAt : null, warnAt: typeof warnAt === "string" ? warnAt : null };
}

/** Whole days left, rounded up; null when no countdown applies yet. */
export function countdownDays(keep: SessionKeep | null, now = Date.now()): number | null {
	if (!keep || keep.pinned || !keep.expiresAt || !keep.warnAt || now < Date.parse(keep.warnAt)) return null;
	return Math.max(0, Math.ceil((Date.parse(keep.expiresAt) - now) / DAY));
}

export function countdownText(days: number): string {
	return days <= 0 ? "Deletes today" : days === 1 ? "Deletes in 1 day" : `Deletes in ${days} days`;
}

/** The tutorial's scripted lesson, listed while the tour runs: it opens nothing. */
export function isTourRow(chat: object): boolean {
	return (chat as { tour?: unknown }).tour === true;
}

export async function setSessionPinned(chatId: string, pinned: boolean): Promise<SessionKeep> {
	const response = await fetch(`/api/hosted/sessions/${encodeURIComponent(chatId)}/pin`, {
		method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pinned }),
	});
	const keep = response.ok ? keepOf(await response.json().catch(() => null)) : null;
	if (!keep) throw new Error("Couldn't update the session. Try again.");
	return keep;
}

/** A row's keep state, with a local answer from the pin route until the list catches up. */
export function useRowKeep(chat: object) {
	const listed = keepOf(chat);
	const [local, setLocal] = useState<SessionKeep | null>(null);
	// The list confirmed the change (or moved on): drop the local answer.
	const listedPinned = listed?.pinned;
	useEffect(() => { setLocal(old => old && old.pinned === listedPinned ? null : old); }, [listedPinned]);
	return [local ?? listed, setLocal] as const;
}

/** The orange row's second line: "Deletes in 5 days". */
export function ExpiryMeta({ days }: { days: number }) {
	return <span data-testid="session-countdown" className="block text-xs font-medium text-warning">{countdownText(days)}</span>;
}

/** Keep / Stop keeping at the row's right edge. Not inside the row's own button. */
export function RowKeep({ chatId, title, keep, onChange }: {
	chatId: string; title: string; keep: SessionKeep; onChange: (next: SessionKeep) => void;
}) {
	const [busy, setBusy] = useState(false);
	const [notice, setNotice] = useState("");
	const days = countdownDays(keep);
	const state = keep.pinned ? "kept" : days !== null ? "expiring" : "idle";
	const toggle = async () => {
		if (busy) return;
		setBusy(true);
		setNotice("");
		try {
			const next = await setSessionPinned(chatId, !keep.pinned);
			onChange(next);
			setNotice(next.pinned ? `Kept ${title}.` : `Stopped keeping ${title}.`);
		} catch {
			setNotice("Couldn't update the session. Try again.");
		} finally { setBusy(false); }
	};
	return <>
		<button type="button" data-testid="session-pin" data-row-keep={state} aria-pressed={keep.pinned} disabled={busy}
			aria-label={keep.pinned ? `Stop keeping ${title}` : `Keep ${title}`}
			title={keep.pinned ? "Kept. Click to stop keeping" : "Keep this session"}
			onClick={() => void toggle()}
			className={cn("uuais-row-keep absolute top-1/2 right-2 flex size-7 -translate-y-1/2 items-center justify-center rounded-md transition-[opacity,background-color,color] hover:bg-accent focus-visible:opacity-100 disabled:opacity-60",
				state === "expiring" ? "text-warning hover:text-foreground" : "text-muted-foreground hover:text-foreground")}>
			{/* Kept rows show a filled pin; hovering offers "stop keeping". */}
			<PinIcon className={cn("size-3.5", keep.pinned && "uuais-pin-kept fill-current")} aria-hidden />
			{keep.pinned && <PinOffIcon className="uuais-pin-off size-3.5" aria-hidden />}
		</button>
		<span role="status" className="sr-only">{notice}</span>
	</>;
}

/** Wraps one sidebar session row: the row reads the merged keep state, and Keep
 *  sits beside it (a sibling, never inside the row's own button). */
export function HostedKeepRow<T extends { id: string; title: string }>({ chat, hosted, children }: { chat: T; hosted: boolean; children: (chat: T) => React.ReactNode }) {
	const [keep, setLocal] = useRowKeep(chat);
	if (!hosted) return <>{children(chat)}</>;
	return <>
		{children(keep ? { ...chat, ...keep } : chat)}
		{keep && <RowKeep chatId={chat.id} title={chat.title} keep={keep} onChange={setLocal} />}
	</>;
}

/** The row's expiry, when its countdown shows: null otherwise. */
export function rowExpiryDays(chat: object): number | null {
	return countdownDays(keepOf(chat));
}
