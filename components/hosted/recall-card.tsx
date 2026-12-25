"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { ToolContentResponse } from "@/components/ai-elements/message";
import { Button } from "@/components/ui/button";
import { plainMath } from "@/lib/plain-math";
import { prefersLiteMotion } from "./boot/paint";
import { pickRecall, type RecallItem } from "./recall-pick";
import { studentGraph } from "./student-graph";

/** Only a real wait earns the card: replies that start sooner never see it. */
const SHOW_AFTER_MS = 1200;

/** Items already asked on this page (memory only: a reload forgets them). */
const asked = new Set<string>();

const CARD_TYPE = "[--font-prose:var(--font-ui)] [&_[data-streamdown=inline-code]]:[font-size:inherit] [&_[data-streamdown=inline-code]]:[color:inherit]";

/**
 * UUAIS "while the tutor thinks", concept A: "Recall while you wait".
 *
 * Mounted as a zero-height tail anchor after the transcript's Thinking note.
 * While a turn is waiting it may show ONE retrieval question from the
 * student's own knowledge graph (recall-pick.ts): reveal, rate yourself,
 * done. Nothing relevant: it renders nothing, and the Thinking note stays the
 * only indicator, exactly as before.
 *
 * Rules it keeps:
 * - It never takes focus. Focus only enters on the student's own Tab or click,
 *   and if the card leaves while holding focus, focus returns where it came from.
 * - It leaves without moving the transcript. When the reply starts streaming,
 *   its box stays behind as a reserve that shrinks exactly as fast as the
 *   reply grows above it, so the transcript's height (and scroll) holds still.
 * - Ratings are not stored. Hosted LearnHarness has no review scheduler for
 *   graph propositions (the flashcards plugin's FSRS store is a desktop plugin
 *   and the hosted plugin host is off), so the rating is the student's own
 *   check only.
 */
export function RecallWhileYouWait({ chatId, waiting }: { chatId: string; waiting: boolean }) {
	const [item, setItem] = useState<RecallItem | null>(null);
	const [revealed, setRevealed] = useState(false);
	const [leaving, setLeaving] = useState(false);
	const [lite] = useState(() => typeof window !== "undefined" && prefersLiteMotion());
	const wrapRef = useRef<HTMLDivElement>(null);
	const cardRef = useRef<HTMLElement>(null);
	const returnFocus = useRef<HTMLElement | null>(null);
	const lastBox = useRef<{ top: number; height: number } | null>(null);
	/** The document y the transcript's tail must keep reaching (card bottom). */
	const heldBottom = useRef<number | null>(null);
	const holding = useRef<MutationObserver | null>(null);

	const release = () => {
		holding.current?.disconnect();
		holding.current = null;
		heldBottom.current = null;
		if (wrapRef.current) wrapRef.current.style.minHeight = "";
	};
	const giveBackFocus = () => {
		const card = cardRef.current;
		if (!card || !card.contains(document.activeElement)) return;
		const back = returnFocus.current;
		if (back && back.isConnected) back.focus({ preventScroll: true });
		else (document.activeElement as HTMLElement | null)?.blur();
	};
	/** Card out of the flow, its space kept: it fades in place, nothing moves. */
	const leave = () => {
		const wrap = wrapRef.current;
		const box = lastBox.current;
		if (!wrap || !box) return;
		if (heldBottom.current === null) heldBottom.current = box.top + box.height;
		wrap.style.minHeight = `${Math.max(0, heldBottom.current - wrap.offsetTop)}px`;
		giveBackFocus();
		setLeaving(true);
	};

	// A new wait: drop the old reserve, then maybe ask, once the wait is real.
	useEffect(() => {
		if (!waiting) return;
		release();
		let cancelled = false;
		const timer = window.setTimeout(() => {
			void studentGraph().then(graph => {
				if (cancelled || !graph) return;
				const next = pickRecall(graph, chatId, asked);
				if (!next) return;
				asked.add(next.id);
				returnFocus.current = null;
				setRevealed(false);
				setLeaving(false);
				setItem(next);
			});
		}, SHOW_AFTER_MS);
		return () => {
			cancelled = true;
			window.clearTimeout(timer);
		};
	}, [waiting, chatId]);

	useEffect(() => () => release(), []);

	// The fade ends: the card unmounts; its reserve stays until the reply fills it.
	useEffect(() => {
		if (!leaving) return;
		const done = window.setTimeout(() => {
			setItem(null);
			setLeaving(false);
			lastBox.current = null;
		}, lite ? 120 : 160);
		return () => window.clearTimeout(done);
	}, [leaving, lite]);

	// The reply started (or the wait ended). Before this commit paints, hold
	// the tail's bottom where the card ended; then, on every transcript DOM
	// change (a mutation observer runs before paint, so no frame shows a jump),
	// shrink the reserve by exactly what the reply has grown above it.
	useLayoutEffect(() => {
		if (waiting) return;
		if (item && !leaving) leave();
		const wrap = wrapRef.current;
		if (!wrap || heldBottom.current === null) return;
		const bottom = heldBottom.current;
		const hold = () => {
			const reserve = Math.max(0, bottom - wrap.offsetTop);
			wrap.style.minHeight = reserve > 0 ? `${reserve}px` : "";
			if (reserve > 0) return;
			heldBottom.current = null;
			holding.current?.disconnect();
			holding.current = null;
		};
		hold();
		if (heldBottom.current !== null && wrap.parentElement && !holding.current) {
			holding.current = new MutationObserver(hold);
			holding.current.observe(wrap.parentElement, { childList: true, subtree: true, characterData: true });
		}
	}, [waiting]);

	// Remember the card's box after every commit while it is in the flow.
	useLayoutEffect(() => {
		const wrap = wrapRef.current;
		if (wrap && item && !leaving) lastBox.current = { top: wrap.offsetTop, height: wrap.offsetHeight };
	});

	// Another session: nothing carries over.
	const firstChat = useRef(chatId);
	useLayoutEffect(() => {
		if (firstChat.current === chatId) return;
		firstChat.current = chatId;
		release();
		setItem(null);
		setLeaving(false);
		lastBox.current = null;
	}, [chatId]);

	// Rating is the student's own check; nothing is recorded (see above).
	const rate = () => leave();

	return (
		<div ref={wrapRef} data-testid="uuais-recall-anchor" className="relative">
			<span role="status" aria-atomic="true" className="sr-only">
				{item && !leaving ? revealed ? item.answer : `Recall while you wait. ${item.cue}` : ""}
			</span>
			{item && (
				<section
					ref={cardRef}
					aria-label="Recall while you wait"
					data-testid="uuais-recall"
					data-motion={lite ? "lite" : "full"}
					data-state={leaving ? "out" : "in"}
					inert={leaving || undefined}
					onFocus={event => {
						if (!returnFocus.current && event.relatedTarget instanceof HTMLElement && !event.currentTarget.contains(event.relatedTarget)) returnFocus.current = event.relatedTarget;
					}}
					className={`uuais-recall mt-[calc(0.5*var(--lh-transcript-line))] w-full max-w-[34rem] rounded-lg border border-border bg-card/85 px-3.5 pb-3 pt-3 font-ui text-foreground shadow-[0_1px_2px_oklch(0_0_0/5%),0_12px_32px_-8px_oklch(0_0_0/12%)] backdrop-blur-md backdrop-saturate-150${leaving ? " absolute inset-x-0 top-0" : ""}`}
				>
					<p className="text-xs text-foreground/75">While the tutor thinks, try to recall:</p>
					<RecallBody item={item} revealed={revealed} onReveal={() => setRevealed(true)} rate={rate} />
				</section>
			)}
		</div>
	);
}


export function RecallBody({ item, revealed, onReveal, rate, desk = false }: {
	item: RecallItem; revealed: boolean; onReveal: () => void; rate: () => void; desk?: boolean;
}) {
	const answerId = useId();
	const rating = useRef<HTMLButtonElement>(null);
	useLayoutEffect(() => {
		if (revealed) rating.current?.focus({ preventScroll: true });
	}, [revealed]);
	return (
		<>
			<ToolContentResponse mode="static" className={`${CARD_TYPE} mt-1 font-medium [--lh-prose-size:var(--text-sm)] [--lh-prose-leading:1.4]`}>
				{plainMath(item.cue)}
			</ToolContentResponse>
			<div id={answerId} className="uuais-recall-answer grid" data-open={revealed || undefined} aria-hidden={!revealed} inert={!revealed}>
				<div className="min-h-0 overflow-hidden">
					<ToolContentResponse mode="static" className={`${CARD_TYPE} pt-2 text-foreground/75 [--lh-prose-size:var(--text-xs)] [--lh-prose-leading:1.6]`}>
						{plainMath(item.answer)}
					</ToolContentResponse>
				</div>
			</div>
			<div className="mt-2.5 flex flex-wrap items-center gap-1.5">
				{!revealed ? (
					<Button type="button" size="xs" variant="outline" aria-expanded={false} aria-controls={answerId} onClick={onReveal}>
						Reveal
					</Button>
				) : (
					<div role="group" aria-label="How well did you recall it?" className="flex flex-wrap gap-1.5">
						<Button ref={rating} type="button" size="xs" variant="outline" onClick={rate}>{desk ? "Didn’t know" : "Again"}</Button>
						<Button type="button" size="xs" variant="outline" onClick={rate}>{desk ? "Partly" : "Hard"}</Button>
						<Button type="button" size="xs" variant="outline" onClick={rate}>{desk ? "Knew it" : "Got it"}</Button>
					</div>
				)}
				{!desk && <span className="ml-auto text-[11px] text-foreground/75">From your map</span>}
			</div>
		</>
	);
}
