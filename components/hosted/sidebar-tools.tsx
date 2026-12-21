"use client";

/**
 * Hosted sidebar tools at the foot of the sidebar: Feedback (under "Take the
 * tour") and the AI allowance meter (right of Settings). Both talk to the gateway on the same origin with the
 * session cookie (gateway/src/routes/ai-keys.ts `GET /gw/api/ai-keys/usage`,
 * `POST /gw/api/feedback`). Neither sends anything from the student's sessions.
 */
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { MessageSquareTextIcon } from "lucide-react";
import { MenuShell } from "@/components/menu-shell";
import { Button } from "@/components/ui/button";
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
const usd = (n: number | null) => n === null ? "–" : `$${n.toFixed(2)}`;
const when = (d: Date) => new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(d);
const LOW = 0.85;

async function readUsage(signal?: AbortSignal): Promise<Usage> {
	try {
		const response = await fetch("/gw/api/ai-keys/usage", { cache: "no-store", credentials: "same-origin", signal });
		return usageOf(response.status, await response.json().catch(() => null));
	} catch (error) {
		if (signal?.aborted) throw error;
		return { kind: "unavailable" };
	}
}

/** The tiny ring: ink on a hairline track, warning orange when running low. */
export function UsageRing({ share, size = 16 }: { share: number | null; size?: number }) {
	const r = (size - 3) / 2;
	const c = 2 * Math.PI * r;
	const low = share !== null && share >= LOW;
	return <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true" className="uuais-usage-ring -rotate-90">
		<circle cx={size / 2} cy={size / 2} r={r} fill="none" strokeWidth={2} className="stroke-current opacity-25" />
		{share !== null && <circle cx={size / 2} cy={size / 2} r={r} fill="none" strokeWidth={2} strokeLinecap="round"
			className={cn("uuais-usage-arc", low ? "stroke-warning" : "stroke-foreground")}
			strokeDasharray={c} strokeDashoffset={c * (1 - Math.max(share, 0.02))} />}
	</svg>;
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

	const share = usage ? usedShare(usage) : null;
	const label = share !== null ? `AI allowance: ${Math.round(share * 100)}% used` : "AI allowance";
	return <>
		<button ref={anchor} type="button" data-testid="usage-button" aria-label={label} title={label} aria-expanded={open} aria-haspopup="dialog"
			onClick={() => { if (!open) load(); setOpen(!open); }}
			className={cn(TOOL, "ml-auto gap-1 px-1.5 normal-case tracking-normal", share !== null && share >= LOW && "text-warning hover:text-warning")}>
			<UsageRing share={share} />
			{/* The number makes the ring read as a meter, not a spinner. */}
			{share !== null && <span aria-hidden="true" className="font-mono text-[10.5px] tabular-nums">{Math.round(share * 100)}%</span>}
		</button>
		{open && <MenuShell anchorRef={anchor} testid="usage-popover" preferredSide="up" align="right" fitViewport highlightOptions={false} menuClass=""
			onClose={() => { setOpen(false); anchor.current?.focus(); return "closed"; }}>
			<UsagePanel usage={usage} />
		</MenuShell>}
	</>;
}

export function UsagePanel({ usage, now = new Date() }: { usage: Usage | null; now?: Date }) {
	const title = useId();
	const shell = (body: React.ReactNode) => <section role="dialog" aria-labelledby={title} className={PANEL}>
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
				{share !== null ? `${Math.round(share * 100)}% used` : `${usd(usage.usedUsd)} used`}{period && <span className="font-normal text-muted-foreground"> {period}</span>}
			</p>
			{usage.source === "own" && <span className="shrink-0 font-mono text-xs text-muted-foreground">Your key</span>}
		</div>
		{share !== null && <div className="h-1.5 overflow-hidden rounded-full bg-foreground/10" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(share * 100)} aria-label="Allowance used">
			<div className={cn("uuais-usage-bar h-full origin-left rounded-full", low ? "bg-warning" : "bg-foreground")} style={{ transform: `scaleX(${Math.max(share, 0.01)})` }} />
		</div>}
		<dl className="m-0 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 font-mono text-xs">
			<dt className="text-muted-foreground">Used</dt><dd className="m-0 text-right tabular-nums">{usd(usage.usedUsd)}</dd>
			{usage.limitUsd !== null && <><dt className="text-muted-foreground">Left</dt><dd className="m-0 text-right tabular-nums">{usd(usage.remainingUsd)} of {usd(usage.limitUsd)}</dd></>}
			{reset && <><dt className="text-muted-foreground">Resets</dt><dd className="m-0 text-right tabular-nums">{when(reset)}</dd></>}
		</dl>
		{out ? <p className="m-0 text-sm font-medium text-warning">Used up{reset ? ` until ${when(reset)}` : ""}.</p>
			: low ? <p className="m-0 text-sm font-medium text-warning">Running low.</p> : null}
		{usage.source === "own" && <a className="text-sm underline" href="/gw/settings">Manage your key</a>}
	</>);
}

// ── Feedback ────────────────────────────────────────────────────────────────────

const MAX_FEEDBACK = 2000;

/** The page, without the ids in its path: "/chat/:id". Never the query. */
export function feedbackPage(pathname: string): string {
	return pathname.replace(/^\/chat\/(?!new$)[^/]+/, "/chat/:id");
}

/** What goes to the gateway: the message, and the page only when the student asks. */
export function feedbackBody(message: string, includeContext: boolean, pathname: string): { message: string; page?: string; includeContext?: boolean } {
	return { message, ...(includeContext ? { page: feedbackPage(pathname), includeContext: true } : {}) };
}

export function FeedbackButton() {
	const [open, setOpen] = useState(false);
	const anchor = useRef<HTMLButtonElement>(null);
	const close = () => { setOpen(false); anchor.current?.focus(); };
	return <>
		<button ref={anchor} type="button" data-testid="feedback-button" aria-expanded={open} aria-haspopup="dialog" onClick={() => setOpen(!open)} className={TOOL}>
			<MessageSquareTextIcon className="size-3" aria-hidden />
			Feedback
		</button>
		{open && <MenuShell anchorRef={anchor} testid="feedback-popover" preferredSide="up" align="left" fitViewport highlightOptions={false} menuClass=""
			onClose={() => { close(); return "closed"; }}>
			<FeedbackForm onDone={close} />
		</MenuShell>}
	</>;
}

type SendState = { kind: "idle" | "sending" | "sent" } | { kind: "error"; message: string };

export function FeedbackForm({ onDone, send = postFeedback }: { onDone: () => void; send?: typeof postFeedback }) {
	const [message, setMessage] = useState("");
	const [context, setContext] = useState(false);
	const [state, setState] = useState<SendState>({ kind: "idle" });
	const ids = { title: useId(), hint: useId(), error: useId() };
	useEffect(() => {
		if (state.kind !== "sent") return;
		const t = setTimeout(onDone, 2200);
		return () => clearTimeout(t);
	}, [state.kind, onDone]);
	if (state.kind === "sent") return <section role="dialog" aria-labelledby={ids.title} className={PANEL}>
		<h2 id={ids.title} className="m-0 text-base font-semibold tracking-tight" role="status">Thanks for the feedback.</h2>
	</section>;
	const submit = async (event: React.FormEvent) => {
		event.preventDefault();
		const text = message.trim();
		if (!text || state.kind === "sending") return;
		setState({ kind: "sending" });
		setState(await send(feedbackBody(text, context, location.pathname)));
	};
	const error = state.kind === "error" ? state.message : "";
	return <section role="dialog" aria-labelledby={ids.title} className={PANEL}>
		<form className="flex flex-col gap-3" onSubmit={e => void submit(e)}>
			<label htmlFor={ids.title + "-m"} id={ids.title} className="m-0 text-base font-semibold tracking-tight">Feedback</label>
			<textarea id={ids.title + "-m"} value={message} maxLength={MAX_FEEDBACK} rows={4} required
				aria-describedby={error ? ids.error : undefined} aria-invalid={!!error || undefined}
				placeholder="What works, what doesn't, what you'd change"
				onChange={e => { setMessage(e.target.value); if (state.kind === "error") setState({ kind: "idle" }); }}
				className="min-h-24 w-full resize-y rounded-md border border-input bg-background px-3 py-2 text-sm placeholder:text-muted-foreground focus-visible:border-ring focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40" />
			<label className="flex items-start gap-2 text-sm">
				<input type="checkbox" checked={context} onChange={e => setContext(e.target.checked)} aria-describedby={ids.hint} className="mt-0.5 size-4 shrink-0" />
				<span>Include page and browser info<span id={ids.hint} className="block text-xs text-muted-foreground">The page address and browser version. Never your sessions.</span></span>
			</label>
			{error && <p id={ids.error} role="alert" className="m-0 text-sm text-destructive">{error}</p>}
			<div className="flex items-center justify-between gap-2">
				<span className={cn("font-mono text-xs text-muted-foreground", message.length < MAX_FEEDBACK - 200 && "invisible")} aria-hidden="true">{MAX_FEEDBACK - message.length}</span>
				<Button type="submit" size="sm" disabled={!message.trim() || state.kind === "sending"}>{state.kind === "sending" ? "Sending…" : "Send"}</Button>
			</div>
		</form>
	</section>;
}

export async function postFeedback(body: { message: string; page?: string; includeContext?: boolean }): Promise<SendState> {
	try {
		const response = await fetch("/gw/api/feedback", {
			method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
		});
		if (response.ok) return { kind: "sent" };
		const code = ((await response.json().catch(() => null)) as { error?: unknown } | null)?.error;
		if (code === "rate_limited" || response.status === 429) return { kind: "error", message: "You've sent a lot of feedback recently. Try again later." };
		if (response.status === 401 || response.status === 423) return { kind: "error", message: "Sign in again to send feedback." };
		return { kind: "error", message: "That didn't send. Try again." };
	} catch {
		return { kind: "error", message: "That didn't send. Check your connection and try again." };
	}
}
