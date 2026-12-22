"use client";

import { useLayoutEffect, useRef, type RefObject } from "react";
import { prefersLiteMotion, watchFrames } from "./boot/paint";
import { UUAIS_UI } from "./flags";

// The marginalia remounts on each question. Remember its last position in
// this document only. The always-mounted header tracks its own moves.
const lastCurrent = new Map<string, string>();

export function usePlanProgressMotion(ref: RefObject<SVGSVGElement | HTMLSpanElement | null>, nodeIds: readonly string[], currentId: string | null | undefined, enabled: boolean) {
	const key = JSON.stringify(nodeIds);
	const move = useRef<{ key: string; id: string; from?: string } | null>(null);
	useLayoutEffect(() => {
		const root = ref.current;
		if (!enabled || !root || !currentId) return;
		const diagram = root.tagName.toLowerCase() === "svg";
		if (diagram && !UUAIS_UI) return;
		const plan = (window.location?.pathname ?? "") + key;
		// Strict Mode replays mount effects. Keep the same transition until
		// the actual position changes, including across marginalia remounts.
		if (move.current?.key !== plan || move.current.id !== currentId) {
			const from = move.current?.key === plan ? move.current.id : diagram ? lastCurrent.get(plan) : undefined;
			move.current = { key: plan, id: currentId, from };
			if (diagram) lastCurrent.set(plan, currentId);
		}
		const { from } = move.current;
		root.setAttribute("data-uuais-motion", "");
		if (!from || from === currentId) return;

		const nodes = Array.from(root.querySelectorAll(diagram ? "g[data-status]" : "i"));
		const ids: string[] = JSON.parse(key);
		const start = nodes[ids.indexOf(from)];
		const end = nodes[ids.indexOf(currentId)];
		if (!start || !end) return;
		const edge = diagram
			? root.querySelector(`path[data-plan-edge="${CSS.escape(from + "->" + currentId)}"]`)
			: start.nextElementSibling === end ? start : null;
		const lite = prefersLiteMotion();
		const fade = () => {
			root.classList.remove("step-advance");
			root.classList.add("step-fade");
		};
		start.classList.add("step-finished");
		end.classList.add("step-arrived");
		if (lite) fade();
		else {
			root.classList.add("step-advance");
			edge?.classList.add("step-trail");
		}
		const stop = lite ? undefined : watchFrames(800, fade);
		return () => {
			stop?.();
			root.classList.remove("step-advance", "step-fade");
			start.classList.remove("step-finished");
			end.classList.remove("step-arrived");
			edge?.classList.remove("step-trail");
		};
	}, [ref, key, currentId, enabled]);
}
