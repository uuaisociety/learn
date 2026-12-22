"use client";

import { useEffect, useRef, useState } from "react";
import { EllipsisIcon } from "lucide-react";
import type { Outcome } from "@/plugins/course-selector/src/atlas";

export function nextOpenOutcome(outcomes: Outcome[], marks: Record<string, { status: string }>) {
	return outcomes.find(o => marks[o.id]?.status !== "demonstrated");
}

export function OutcomeMenu({ id, shown, onMark }: { id: string; shown: boolean; onMark: () => void }) {
	const [open, setOpen] = useState(false);
	const trigger = useRef<HTMLButtonElement>(null);
	const item = useRef<HTMLButtonElement>(null);
	useEffect(() => {
		if (!open) return;
		item.current?.focus();
		const dismiss = (e: PointerEvent) => {
			if (!trigger.current?.parentElement?.contains(e.target as Node)) setOpen(false);
		};
		document.addEventListener("pointerdown", dismiss);
		return () => document.removeEventListener("pointerdown", dismiss);
	}, [open]);
	const close = () => {
		setOpen(false);
		trigger.current?.focus();
	};
	return <span className="relative inline-flex" onBlur={event => {
		if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
	}} onKeyDown={event => {
		if (event.key === "Escape" && open) close();
		else if (event.key === "ArrowDown" || event.key === "ArrowUp") setOpen(true);
		else return;
		event.preventDefault();
		event.stopPropagation();
	}}>
		<button type="button" ref={trigger} aria-label={`Actions for ${id}`} aria-haspopup="menu" aria-expanded={open}
			className="grid size-7 place-items-center rounded-md hover:bg-background focus-visible:outline-2 focus-visible:outline-ring"
			onClick={() => setOpen(!open)}><EllipsisIcon size={16} aria-hidden /></button>
		{open && <span role="menu" aria-label={`Actions for ${id}`} className="absolute right-0 top-full z-10 rounded-lg border bg-card p-1 shadow-md">
			<button ref={item} type="button" role="menuitem" className="rounded-md px-3 py-2 text-sm hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring"
				onClick={() => { close(); onMark(); }}>{shown ? "Undo" : "I know this"}</button>
		</span>}
	</span>;
}
