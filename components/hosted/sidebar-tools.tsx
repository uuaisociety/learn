"use client";

/**
 * Hosted sidebar tools at the foot of the sidebar: Feedback (under Tour) and the AI allowance meter (under Settings). Feedback is a mailto: link to UUAIS IT.
 * The meter reads the gateway on the same origin with the session cookie
 * (gateway/src/routes/ai-keys.ts `GET /gw/api/ai-keys/usage`). Neither sends anything from the student's sessions.
 */
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { MessageSquareTextIcon } from "lucide-react";
import { usePathname } from "next/navigation";
import { MenuShell } from "@/components/menu-shell";
import { cn } from "@/lib/utils";

const TOOL = "flex items-center gap-1.5 rounded-md px-2 py-1.5 text-xs uppercase tracking-wider text-muted-foreground transition-colors hover:bg-accent hover:text-foreground aria-expanded:bg-accent aria-expanded:text-foreground";
const PANEL = "uuais-tool-panel flex w-64 flex-col gap-3 rounded-xl border p-4 text-card-foreground";
const EYEBROW = "m-0 text-xs font-medium uppercase tracking-wide text-muted-foreground";

// ── AI allowance ────────────────────────────────────────────────────────────────

export type Usage =
	| { kind: "ok"; source: "uuais" | "own"; limitUsd: number | null; usedUsd: number | null; remainingUsd: number | null; reset: string | null }
	| { kind: "locked" } | { kind: "no-key" } | { kind: "unavailable" };

/** The gateway's answer, as the meter reads it. OpenRouter's `usage` is all-time
 *  spend; the period's spend is the limit less what remains. */
export function usageOf(status: number, body: unknown): Usage {
	if (status === 423) return { kind: "locked" };
	if (status === 404) return { kind: "no-key" };
	if (status !== 200 || !body || typeof body !== "object") return { kind: "unavailable" };
	const b = body as Record<string, unknown>;
	const num = (v: unknown) => typeof v === "number" && Number.isFinite(v) ? v : null;
	const limitUsd = num(b.limitUsd);
	const remainingUsd = num(b.remainingUsd);
	const usedUsd = limitUsd !== null && remainingUsd !== null ? Math.max(0, limitUsd - remainingUsd) : num(b.usageUsd);
	return { kind: "ok", source: b.source === "own" ? "own" : "uuais", limitUsd, usedUsd, remainingUsd, reset: typeof b.limitReset === "string" ? b.limitReset : null };
}

/** Share of the period's limit used, 0–1; null without a limit. */
export function usedShare(usage: Usage): number | null {
	if (usage.kind !== "ok" || !usage.limitUsd || usage.usedUsd === null) return null;
	return Math.min(1, Math.max(0, usage.usedUsd / usage.limitUsd));
}

/** When OpenRouter next resets a limit: midnight UTC; weeks start on Monday. */
export function nextReset(reset: string | null, now = new Date()): Date | null {
	const midnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
	if (reset === "daily") return new Date(midnight + 86_400_000);
	if (reset === "weekly") {
		const daysToMonday = ((8 - now.getUTCDay()) % 7) || 7;
		return new Date(midnight + daysToMonday * 86_400_000);
	}
	if (reset === "monthly") return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
	return null;
}

const PERIOD: Record<string, string> = { daily: "today", weekly: "this week", monthly: "this month" };
/** The share as students see it: never dollars. A little use reads "<1%", and only a spent allowance reads 100%. */
export const percent = (share: number) => share <= 0 ? "0%" : share < 0.01 ? "<1%" : share < 1 ? `${Math.min(99, Math.round(share * 100))}%` : "100%";
const when = (d: Date) => new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(d);
const LOW = 0.85;
/** The sidebar keeps quiet until less than half the allowance is left. Settings always shows it. */
export const worthShowing = (usage: Usage) => (usedShare(usage) ?? 0) > 0.5;

export async function readUsage(signal?: AbortSignal): Promise<Usage> {
	try {
		const response = await fetch("/gw/api/ai-keys/usage", { cache: "no-store", credentials: "same-origin", signal });
		return usageOf(response.status, await response.json().catch(() => null));
	} catch (error) {
		if (signal?.aborted) throw error;
		return { kind: "unavailable" };
	}
}

export function UsageMeter({ usage }: { usage: Usage | null }) {
	const share = usage && usedShare(usage);
	return <>
		<span>AI allowance{share !== null && share !== undefined && ` · ${percent(share)}`}</span>
		{share !== null && <span className="study-meter" aria-hidden><span style={{ width: `${share * 100}%` }} /></span>}
	</>;
}

export function UsageButton() {
	const [usage, setUsage] = useState<Usage | null>(null);
	const [open, setOpen] = useState(false);
	const anchor = useRef<HTMLButtonElement>(null);
	const loaded = useRef(0);
	const pending = useRef<AbortController | null>(null);
	const load = useCallback(() => {
		pending.current?.abort();
		const controller = new AbortController();
		pending.current = controller;
		loaded.current = Date.now();
		readUsage(controller.signal).then(next => { if (!controller.signal.aborted) setUsage(next); }, () => {});
	}, []);
	useEffect(() => {
		load();
		// Back to a tab after a while: the meter may be stale. One request, not a poll.
		const onVisible = () => { if (document.visibilityState === "visible" && Date.now() - loaded.current > 120_000) load(); };
		document.addEventListener("visibilitychange", onVisible);
		return () => { document.removeEventListener("visibilitychange", onVisible); pending.current?.abort(); };
	}, [load]);

	if (!open && !(usage && worthShowing(usage))) return null;
	return <>
		<button ref={anchor} type="button" data-testid="usage-button" aria-expanded={open} aria-haspopup="dialog"
			onClick={() => { if (!open) load(); setOpen(!open); }}
			className={cn(TOOL, "w-full flex-col items-stretch text-left tabular-nums")}>
			<UsageMeter usage={usage} />
		</button>
		{open && <MenuShell anchorRef={anchor} testid="usage-popover" preferredSide="up" align="right" fitViewport highlightOptions={false} menuClass=""
			onClose={() => { setOpen(false); anchor.current?.focus(); return "closed"; }}>
			<UsagePanel usage={usage} />
		</MenuShell>}
	</>;
}

/** Settings → Account: always there, whatever is left. */
export function UsageSetting() {
	const [usage, setUsage] = useState<Usage | null>(null);
	useEffect(() => {
		const controller = new AbortController();
		readUsage(controller.signal).then(next => { if (!controller.signal.aborted) setUsage(next); }, () => {});
		return () => controller.abort();
	}, []);
	return <UsagePanel usage={usage} plain />;
}

export function UsagePanel({ usage, now = new Date(), plain = false }: { usage: Usage | null; now?: Date; plain?: boolean }) {
	const title = useId();
	const shell = (body: React.ReactNode) => plain
		? <section aria-labelledby={title} data-testid="account-usage" className="flex flex-col gap-2 pb-2">
			<h3 id={title} className="m-0 text-sm text-foreground">AI allowance</h3>
			{body}
		</section>
		: <section role="dialog" aria-labelledby={title} className={PANEL}>
			<h2 id={title} className={EYEBROW}>AI allowance</h2>
			{body}
		</section>;
	if (!usage) return shell(<p className="m-0 text-sm text-muted-foreground" role="status">Loading…</p>);
	if (usage.kind === "locked") return shell(<>
		<p className="m-0 text-sm">Unlock your account to see your allowance.</p>
		<a className="text-sm font-medium underline" href={`/gw/unlock?next=${encodeURIComponent(location.pathname)}`}>Unlock</a>
	</>);
	if (usage.kind === "no-key") return shell(<>
		<p className="m-0 text-sm">No AI key is active.</p>
		<a className="text-sm font-medium underline" href="/gw/settings">Account settings</a>
	</>);
	if (usage.kind === "unavailable") return shell(<p className="m-0 text-sm" role="status">Usage isn&rsquo;t available right now. Try again in a minute.</p>);

	const share = usedShare(usage);
	const reset = nextReset(usage.reset, now);
	const period = usage.reset ? PERIOD[usage.reset] ?? "" : "";
	const low = share !== null && share >= LOW;
	const out = usage.remainingUsd !== null && usage.remainingUsd <= 0;
	return shell(<>
		<div className="flex items-baseline justify-between gap-3">
			<p className="m-0 text-base font-semibold tracking-tight">
				{share !== null ? <>{percent(share)} used{period && <span className="font-normal text-muted-foreground"> {period}</span>}</> : "No limit set"}
			</p>
			{usage.source === "own" && <span className="shrink-0 font-mono text-xs text-muted-foreground">Your key</span>}
		</div>
		{share !== null && <div className="h-1.5 overflow-hidden rounded-full bg-foreground/10" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(share * 100)} aria-label="Allowance used">
			<div className={cn("uuais-usage-bar h-full origin-left rounded-full", low ? "bg-warning" : "bg-foreground")} style={{ transform: `scaleX(${Math.max(share, 0.01)})` }} />
		</div>}
		{reset && share !== null && <p className="m-0 font-mono text-xs text-muted-foreground tabular-nums">Resets {when(reset)}</p>}
		{out ? <p className="m-0 text-sm font-medium text-warning">Used up{reset ? ` until ${when(reset)}` : ""}.</p>
			: low ? <p className="m-0 text-sm font-medium text-warning">Running low.</p> : null}
		{usage.source === "own" && <a className="text-sm underline" href="/gw/settings">Manage your key</a>}
	</>);
}

// ── Feedback ────────────────────────────────────────────────────────────────────

/** The page, without the ids in its path: "/chat/:id". Never the query. */
export function feedbackPage(pathname: string): string {
	return pathname.replace(/^\/chat\/(?!new$)[^/]+/, "/chat/:id");
}

/** A mail to UUAIS IT from the student's own mail app, with the page (ids
 *  removed) and the app version below the message. Nothing from their sessions. */
export function feedbackMailto(pathname: string, version = process.env.LH_VERSION ?? ""): string {
	const body = ["", "", "--", `Page: ${feedbackPage(pathname)}`, ...(version ? [`Version: ${version}`] : [])].join("\r\n");
	return `mailto:it@uuais.com?subject=${encodeURIComponent("UUAIS Learning System feedback")}&body=${encodeURIComponent(body)}`;
}

export function FeedbackButton() {
	const pathname = usePathname() ?? "/";
	return <a href={feedbackMailto(pathname)} data-testid="feedback-button" className={TOOL}>
		<MessageSquareTextIcon className="size-3" aria-hidden />
		Feedback
	</a>;
}
