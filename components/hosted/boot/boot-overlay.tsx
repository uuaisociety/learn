"use client";

import { useEffect, useState } from "react";
import { studentGraph } from "../student-graph";

/**
 * The client half of the boot screen: the server renders the overlay and its
 * pre-paint script (boot-screen.tsx); hydration is the "app ready" signal.
 * On hydration the status line shows the last real step ("Notebook opened")
 * as the overlay dissolves into the app, then the node unmounts. Afterwards,
 * in idle time, the student's graph is read once to refresh the anonymous map
 * shape for the next unlock.
 */
export function BootOverlay({ markup, script, opened }: { markup: string; script: string; opened: { en: string; sv: string } }) {
	const [gone, setGone] = useState(false);

	useEffect(() => {
		const root = document.getElementById("uuais-boot");
		if (!root) return;
		const status = root.querySelector(".uuais-boot-status");
		if (status) {
			const line = document.createElement("span");
			line.textContent = root.getAttribute("data-lang") === "sv" ? opened.sv : opened.en;
			status.replaceChildren(line);
		}
		root.setAttribute("aria-hidden", "true");
		root.classList.add("is-leaving");
		let finished = false;
		const finish = () => {
			if (finished) return;
			finished = true;
			setGone(true);
			const idle = window.requestIdleCallback ?? ((fn: () => void) => window.setTimeout(fn, 400));
			idle(() => void studentGraph());
		};
		const onEnd = (event: TransitionEvent) => {
			if (event.target === root && event.propertyName === "opacity") finish();
		};
		root.addEventListener("transitionend", onEnd);
		const fallback = window.setTimeout(finish, 700);
		return () => {
			root.removeEventListener("transitionend", onEnd);
			window.clearTimeout(fallback);
		};
	}, [opened]);

	if (gone) return null;
	return (
		<>
			<div id="uuais-boot" className="uuais-boot has-failsafe" suppressHydrationWarning dangerouslySetInnerHTML={{ __html: markup }} />
			<script suppressHydrationWarning dangerouslySetInnerHTML={{ __html: script }} />
		</>
	);
}
