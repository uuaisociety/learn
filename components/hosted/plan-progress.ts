"use client";

import { useLayoutEffect, useRef, type RefObject } from "react";
import { prefersLiteMotion, watchFrames } from "./boot/paint";
import { UUAIS_UI } from "./flags";

/**
 * UUAIS: progress in the lesson plan, animated.
 *
 * The plan's "current" node is derived from the transcript (the most recent
 * tagged check; contracts/plan.ts). When it moves from A to B the diagram
 * changes state in one frame; this hook explains that move:
 *   1. A's highlight fades out where it was;
 *   2. if the plan has a direct A→B dependency, the edge draws from A to B,
 *      so the step reads as travel along the plan;
 *   3. B's highlight blooms in as the line arrives.
 * About 0.8 s in total, transforms, opacity and one stroke-dashoffset only.
 *
 * Fallbacks: prefers-reduced-motion, or a tab that has already dropped frames
 * (sessionStorage["uuais.motion"] = "lite"), get a 0.2 s cross-fade of the two
 * highlights and nothing else. While the full version plays, a cheap frame
 * check (boot/paint.ts watchFrames: 3 frames over 50 ms) finishes every
 * animation at once and drops the tab to the cross-fade from then on.
 *
 * The marginalia remounts with every question, so the last current node per
 * plan is remembered in memory (never storage) and a move seen on mount plays
 * too. The first sighting of a plan on a page never animates.
 */
const lastCurrent = new Map<string, string>();

const DRAW_MS = 520;
const BLOOM_MS = 560;
const FADE_MS = 200;
const ENTER_DELAY_MS = 220; // lets the marginalia's own fade-in land first

function nodeGroup(svg: SVGSVGElement, id: string) {
	return svg.querySelector<SVGGElement>(`g[data-testid="plan-node-${CSS.escape(id)}"]`);
}

export function usePlanProgressMotion(svgRef: RefObject<SVGSVGElement | null>, nodeIds: readonly string[], currentId: string | null | undefined, enabled: boolean) {
	const key = nodeIds.join("|");
	// This instance's last move, so an effect re-run (React StrictMode, or a
	// re-render mid-move) replays the same move instead of losing it.
	const move = useRef<{ key: string; to: string; from: string | undefined; runs: number } | null>(null);
	useLayoutEffect(() => {
		const svg = svgRef.current;
		if (!UUAIS_UI || !enabled || !svg || !currentId || !key) return;
		svg.setAttribute("data-uuais-motion", "");
		const firstRun = move.current === null;
		if (move.current?.key !== key || move.current.to !== currentId) {
			move.current = { key, to: currentId, from: lastCurrent.get(key), runs: 0 };
		}
		move.current.runs++;
		lastCurrent.set(key, currentId);
		const from = move.current.from;
		if (!from || from === currentId) return;
		const fromGroup = nodeGroup(svg, from);
		const toGroup = nodeGroup(svg, currentId);
		const toGlow = toGroup?.querySelector<SVGRectElement>("rect[data-plan-glow]");
		if (!fromGroup || !toGroup || !toGlow) return;

		const lite = prefersLiteMotion();
		// A diagram that just mounted (the marginalia arriving with a question)
		// waits for its own entrance; a live diagram moves at once.
		const mounted = firstRun || move.current.runs > 1 ? ENTER_DELAY_MS : 0;
		const animations: Animation[] = [];
		const cleanup: Element[] = [];

		// 1. The old highlight, as a ghost that fades where it was.
		const fromBox = fromGroup.querySelector<SVGRectElement>("rect");
		const margin = -Number(toGlow.getAttribute("x") ?? 0);
		if (fromBox) {
			const ghost = toGlow.cloneNode() as SVGRectElement;
			ghost.removeAttribute("data-plan-glow");
			ghost.setAttribute("width", String(Number(fromBox.getAttribute("width") ?? 0) + 2 * margin));
			ghost.setAttribute("height", String(Number(fromBox.getAttribute("height") ?? 0) + 2 * margin));
			ghost.style.pointerEvents = "none";
			fromBox.after(ghost);
			cleanup.push(ghost);
			animations.push(ghost.animate([{ opacity: 1 }, { opacity: 0 }], { duration: lite ? FADE_MS : 380, delay: mounted, easing: "ease-out", fill: "both" }));
		}

		// 2. Travel along a direct A→B dependency, when the plan has one.
		const edge = lite ? null : svg.querySelector<SVGPathElement>(`path[data-plan-edge="${CSS.escape(`${from}->${currentId}`)}"]`);
		let bloomDelay = mounted;
		if (edge) {
			const trail = edge.cloneNode() as SVGPathElement;
			trail.removeAttribute("marker-end");
			trail.removeAttribute("data-plan-edge");
			trail.setAttribute("class", "fill-none stroke-line-strong");
			const length = edge.getTotalLength();
			trail.style.strokeDasharray = `${length}`;
			edge.after(trail);
			cleanup.push(trail);
			// The real edge (already restyled for the new state) waits, dimmed,
			// under the line that draws over it.
			animations.push(edge.animate([{ opacity: 0.3 }, { opacity: 0.3 }], { duration: mounted + DRAW_MS }));
			animations.push(trail.animate([{ strokeDashoffset: length }, { strokeDashoffset: 0 }], { duration: DRAW_MS, delay: mounted, easing: "cubic-bezier(0.32, 0.72, 0, 1)", fill: "both" }));
			bloomDelay = mounted + DRAW_MS * 0.55;
		}

		// 3. The new highlight blooms in as the line arrives.
		toGlow.style.transformBox = "fill-box";
		toGlow.style.transformOrigin = "center";
		animations.push(
			toGlow.animate(
				lite
					? [{ opacity: 0 }, { opacity: 1 }]
					: [{ opacity: 0, transform: "scale(0.9)" }, { opacity: 1, transform: "scale(1)" }],
				{ duration: lite ? FADE_MS : BLOOM_MS, delay: lite ? mounted : bloomDelay, easing: "cubic-bezier(0.32, 0.72, 0, 1)", fill: "backwards" },
			),
		);

		const settle = () => animations.forEach(a => a.finish());
		const stopWatch = lite ? () => {} : watchFrames(bloomDelay + BLOOM_MS, settle);
		void Promise.allSettled(animations.map(a => a.finished)).then(() => cleanup.forEach(el => el.remove()));
		return () => {
			stopWatch();
			animations.forEach(a => a.cancel());
			cleanup.forEach(el => el.remove());
		};
	}, [svgRef, key, currentId, enabled]);
}
