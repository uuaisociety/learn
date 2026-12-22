"use client";

import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { ArrowRightIcon, CheckIcon, CircleDotIcon } from "lucide-react";
import { derivePlanStatusesLh, type ChatListItem, type LhMessage, type PlanTree } from "@/src/core";
import { studyChecks } from "@/lib/hosted-study-checks";
import { useOptionalInteractionLayers } from "../interaction-layers";
import { isInteractionScopeEligible } from "../plugin-input-focus";
import { usePlanProgressMotion } from "./plan-progress";
import { prefersLiteMotion } from "./boot/paint";
import { useQuickRecap } from "./quick-recap";
import { WaitingQuestion } from "./waiting-question";
import { studyTime } from "./study-time";
import { DeskSessions } from "./desk-session";
import { UnlockedSession } from "./desk-return";

export function CourseCode({ id }: { id: string }) {
	const course = useContext(DeskSessions)?.find(s => s.id === id)?.course;
	return course && <span className="study-code" title={course.title}>{course.code}</span>;
}

export function StepBar({ tree, messages }: { tree: PlanTree; messages: LhMessage[] }) {
	const { current, visited } = useMemo(() => derivePlanStatusesLh(tree, messages), [tree, messages]);
	const bar = useRef<HTMLSpanElement>(null);
	usePlanProgressMotion(bar, tree.nodes.map(n => n.id), current, true);
	const index = tree.nodes.findIndex(n => n.id === current);
	if (index < 0) return <>Plan</>;
	return <span ref={bar} className="study-steps">
		<span aria-hidden>{tree.nodes.map(n => <i key={n.id} data-step={n.id === current ? "current" : visited.has(n.id) ? "done" : undefined} />)}</span>
		<span>Step {index + 1} of {tree.nodes.length}<span> · {tree.nodes[index]!.title}</span></span>
	</span>;
}

/** Match the transcript at entry, never a later question in this visit. */
export function openingQuestion(initial: LhMessage[], live: LhMessage[], pending: string | null, busy: boolean) {
	return !!pending && !busy && initial.length === live.length && initial.at(-1)?.id === live.at(-1)?.id;
}

export function returnDue(updatedAt: string, opened: number, unlocked: boolean) {
	return unlocked || opened - Date.parse(updatedAt) > 3600_000;
}

export function whereWeWere(session: ChatListItem, tree: PlanTree | null, messages: LhMessage[]) {
	if (!tree) return null;
	const { current, visited } = derivePlanStatusesLh(tree, messages);
	const here = tree.nodes.find(n => n.id === current);
	if (!here) return null;
	const { checks } = studyChecks({ ...session, messages }, new Set(tree.nodes.map(n => n.id)), here.id);
	const others = tree.nodes.filter(n => n !== here);
	return {
		current: here.title,
		done: others.filter(n => visited.has(n.id)).map(n => ({ ...n, checks: checks.get(n.id) })),
		next: others.filter(n => !visited.has(n.id)).map(n => n.title),
	};
}

export function WhereWeWere({ id, tree, messages }: { id: string; tree: PlanTree | null; messages: LhMessage[] }) {
	const session = useContext(DeskSessions)?.find(s => s.id === id);
	const unlocked = useContext(UnlockedSession) === id;
	const [opened] = useState(Date.now);
	const due = session && returnDue(session.updatedAt, opened, unlocked);
	if (!session || !due) return null;
	return <ReturnBlock key={id} session={session} tree={tree} messages={messages} />;
}

function ReturnBlock({ session, tree, messages }: { session: ChatListItem; tree: PlanTree | null; messages: LhMessage[] }) {
	const recap = useMemo(() => whereWeWere(session, tree, messages), [session, tree, messages]);
	const quick = useQuickRecap(session.id, messages);
	const button = useRef<HTMLButtonElement>(null);
	const controller = useOptionalInteractionLayers();
	function answer() {
		const dock = button.current?.closest("[data-session-surface]")?.querySelector<HTMLElement>("[data-dock-viewport]");
		if (!dock) return;
		dock.querySelector<HTMLButtonElement>('[data-testid="teach-check-reveal"], [data-testid="question-dock-bar"]')?.click();
		requestAnimationFrame(() => {
			const card = dock.querySelector<HTMLElement>(".study-question");
			if (!card) return;
			const behavior = prefersLiteMotion() ? "instant" : "smooth";
			const first = card.querySelector<HTMLElement>('[data-kbdrow="0"], [data-testid="answer-field"] [role=textbox], [data-plugin-answer] :is([role=textbox], [role=radio], [role=checkbox], input, textarea, button):not(:disabled)');
			card.scrollIntoView({ behavior, block: "nearest" });
			// A tall question can also have its own scrolled answer list.
			first?.scrollIntoView({ behavior, block: "nearest" });
			first?.focus({ preventScroll: true });
		});
	}
	useEffect(() => {
		const enter = (event: KeyboardEvent) => {
			if (event.key !== "Enter" || event.repeat || event.isComposing || event.defaultPrevented ||
				event.ctrlKey || event.shiftKey || event.metaKey || event.altKey || event.target !== document.body ||
				!button.current || !isInteractionScopeEligible(button.current, controller)) return;
			event.preventDefault();
			answer();
		};
		document.addEventListener("keydown", enter, true);
		return () => document.removeEventListener("keydown", enter, true);
	}, [controller]);
	return <><section className="study-return">
		<h2>Where we were</h2>
		<ul>
			{recap?.done.map(({ id, title, checks }) => <li key={id}><CheckIcon /><span>{title}
				{checks && <> · {checks.right} of {checks.total} {checks.total === 1 ? "check" : "checks"} right{checks.confidence.length > 0 && `, ${[...new Set(checks.confidence)].join("%, ")}% sure`}</>}
			</span></li>)}
			<li><CircleDotIcon className="study-current" />{!recap && session.lastQuestion
				? <WaitingQuestion question={session.lastQuestion} />
				: <span>{recap ? `${recap.current} · one question open` : session.title}</span>}</li>
			{!!recap?.next.length && <li className="study-next"><ArrowRightIcon /><span>Next · {recap.next.join(", ")}</span></li>}
		</ul>
		<div><button ref={button} type="button" onClick={answer} aria-keyshortcuts="Enter">Answer the open question <kbd aria-hidden>↵</kbd></button>
			{quick.button}
			<small>Last studied <time dateTime={session.updatedAt}>{studyTime(session.updatedAt, new Date())}</time></small>
		</div>
	</section>
	{quick.answer}</>;
}
