"use client";

import { useContext, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import type { ChatListItem, GraphSnapshot } from "@/src/core";
import { formatHours } from "@/plugins/course-selector/src/budget.ts";
import type { CoursesState } from "@/lib/hosted-courses";
import { useOptionalInteractionLayers } from "../interaction-layers";
import { isInteractionScopeEligible } from "../plugin-input-focus";
import { prefersLiteMotion, watchFrames } from "./boot/paint";
import { deskVisit } from "./desk-growth";
import { WaitingQuestion } from "./waiting-question";
import { studyTime } from "./study-time";
import { DeskSessions } from "./desk-session";
import { RowMeta } from "./session-list";
import { HostedKeepRow, rowExpiryDays } from "../hosted-session-controls";
import { RecallBody } from "./recall-card";
import { pickRecallAny } from "./recall-pick";
import { studentGraph } from "./student-graph";
import { shapeFromGraph } from "./map-shape";

const ChainPicker = dynamic(() => import("../chain-table").then(m => m.ChainTableOverlay));
type Progress = CoursesState["progress"];

function MapTexture({ graph }: { graph: GraphSnapshot }) {
	const [growth, setGrowth] = useState<ReturnType<typeof deskVisit>>([]);
	const [lite, setLite] = useState(prefersLiteMotion);
	const seen = useRef(false);
	useEffect(() => {
		if (seen.current) return;
		seen.current = true;
		setGrowth(deskVisit(graph, Date.now()));
	}, [graph]);
	useEffect(() => {
		if (growth.length && !lite) return watchFrames(850, () => setLite(true));
	}, [growth, lite]);
	// New concepts often have no saved layout yet. Place their small
	// connected subgraph in the visible corner of the texture.
	const points = [...new Set(growth.flatMap(edge => [edge.from, edge.to]))];
	const at = (id: string) => {
		const i = points.indexOf(id);
		return { x: 30 + (i % 3) * 74 + (i > 2 ? 18 : 0), y: 30 + Math.floor(i / 3) * 76 + (i % 2) * 28 };
	};
	const { n, e } = useMemo(() => {
		const shape = shapeFromGraph(graph);
		if (shape.n.length) return shape;
		// Before the first Map visit no coordinates have been saved. Spread
		// only real propositions and edges, without running a graph layout.
		const propositions = graph.propositions.slice(0, 40);
		const positions = Object.fromEntries(propositions.map(({ id }, i) => {
			const radius = Math.sqrt(i + 1);
			return [id, { x: radius * Math.cos(i * 2.4), y: radius * Math.sin(i * 2.4) }];
		}));
		return shapeFromGraph({ ...graph, propositions, positions });
	}, [graph]);
	if (!n.length && !growth.length) return null;
	return (
		<>
		<svg className="desk-map" viewBox="-520 -380 1040 760" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
			{e.map((a, i) => {
				const b = e[i + 1];
				if (i % 2 || b === undefined || a >= 40 || b >= 40) return null;
				return <line key={i} x1={n[a * 2]! * 500} y1={n[a * 2 + 1]! * 350} x2={n[b * 2]! * 500} y2={n[b * 2 + 1]! * 350} />;
			})}
			{n.slice(0, 80).map((x, i) => i % 2 ? null : <circle key={i} cx={x * 500} cy={n[i + 1]! * 350} r="7" />)}
		</svg>
		{growth.length > 0 && <svg className="desk-growth" viewBox="0 0 230 170" data-lite={lite || undefined} aria-hidden="true">
			{growth.map(({ from, to }) => <line key={to} pathLength="1" x1={at(from).x} y1={at(from).y} x2={at(to).x} y2={at(to).y} />)}
			{points.map(id => <circle key={id} cx={at(id).x} cy={at(id).y} r="4" />)}
		</svg>}
		</>
	);
}

function Route({ session }: { session: ChatListItem }) {
	const plan = session.plan!;
	const current = useRef<HTMLLIElement>(null);
	useEffect(() => {
		const step = current.current;
		if (step?.parentElement) step.parentElement.scrollLeft = step.offsetLeft - (step.parentElement.clientWidth - step.offsetWidth) / 2;
	}, [plan.currentIndex]);
	return (
		<ol className="desk-route" aria-label="Lesson plan">
			{Array.from({ length: plan.count }, (_, i) => {
				const here = i === plan.currentIndex;
				const done = session.visitedSteps?.includes(i) ?? i < plan.currentIndex;
				const label = session.stepLabels?.[i] ?? (here ? plan.current : i === plan.currentIndex + 1 ? plan.next : undefined) ?? `Step ${i + 1}`;
				return (
					<li key={i} ref={here ? current : undefined} aria-current={here ? "step" : undefined} data-done={done || undefined}>
						<svg width="100%" height="44" aria-hidden="true">
							{i > 0 && <line x1="0" x2="50%" y1="22" y2="22" />}
							{i < plan.count - 1 && <line x1="50%" x2="100%" y1="22" y2="22" />}
							{(here || done) && <line className="desk-line" pathLength="1" x1={i ? "0" : "50%"} x2={here || i === plan.count - 1 ? "50%" : "100%"} y1="22" y2="22" />}
							<svg x="50%" overflow="visible">
								<g className="desk-point">
									{here && <circle cy="22" r="15" opacity=".14" fill="var(--lh-accent)" />}
									<circle cy="22" r={done || here ? 9 : 8} fill={here ? "var(--lh-accent)" : done ? "currentColor" : "var(--card)"} stroke={here || done ? "none" : "var(--input)"} strokeWidth="1.5" />
									{done && <path d="M-4.5 22l3 3 6-6" fill="none" stroke="var(--background)" strokeWidth="2" strokeLinecap="round" />}
								</g>
							</svg>
						</svg>
						{done && <span className="sr-only">Completed, </span>}<span title={label}>{label}</span>
					</li>
				);
			})}
		</ol>
	);
}

function WarmUp({ graph }: { graph: GraphSnapshot }) {
	const [rated, setRated] = useState<Set<string>>(() => new Set());
	const [revealed, setRevealed] = useState(false);
	const item = useMemo(() => pickRecallAny(graph, rated), [graph, rated]);
	if (!item) return null;
	return (
		<section className="desk-pane desk-recall" aria-live="polite">
			<h2>Warm up first <small>30 s</small></h2>
			<RecallBody desk item={item} revealed={revealed} onReveal={() => setRevealed(true)} rate={() => {
				setRevealed(false);
				setRated(new Set(rated).add(item.id));
			}} />
		</section>
	);
}

function Outcomes({ progress, code }: { progress: Progress; code?: string }) {
	const course = progress.enrolments.find(e => e.ref.split("/").at(-1) === code) ?? progress.enrolments[0];
	if (!course?.totals?.outcomes) return null;
	const { outcomes, demonstrated, nextOpen, ids } = course.totals;
	const hours = progress.budgets?.[course.ref]?.hours;
	const marks = progress.outcomes[course.term ? course.ref + "@" + course.term : course.ref];
	return (
		<section className="desk-pane desk-outcomes">
			<h2>{course.ref.split("/").at(-1)} outcomes <small>{demonstrated} of {outcomes}{hours && ` · Planned ${formatHours(hours)}`}</small></h2>
			<ol>{ids.map(id => {
				const done = marks?.[id]?.status === "demonstrated";
				return <li key={id} data-done={done || undefined} aria-current={id === nextOpen?.id ? "step" : undefined}>
					<span className="sr-only">{done ? "Demonstrated" : "Open"} outcome </span>{id.replace(/^LO/, "")}
				</li>;
			})}</ol>
			{nextOpen && <p>Next up · {nextOpen.id}, {nextOpen.text}</p>}
		</section>
	);
}

function OtherSessions({ current }: { current: string }) {
	const others = useContext(DeskSessions)?.filter(chat => chat.id !== current).slice(0, 3);
	if (!others?.length) return null;
	return <ul className="desk-pane study-others" aria-label="Other sessions">
		{others.map(chat => <li key={chat.id}>
			<HostedKeepRow hosted chat={chat}>{row => <Link prefetch={false} href={"/chat/" + row.id}>
				<span className="block truncate">{row.title}</span>
				<RowMeta chat={row} expiry={rowExpiryDays(row)} time={row.updatedAt.slice(0, 10)} />
			</Link>}</HostedKeepRow>
		</li>)}
	</ul>;
}

function Resume({ session }: { session: ChatListItem }) {
	const { plan, checks, course, lastQuestion } = session;
	const link = useRef<HTMLAnchorElement>(null);
	const controller = useOptionalInteractionLayers();
	useEffect(() => {
		const enter = (event: KeyboardEvent) => {
			if (event.key !== "Enter" || event.defaultPrevented || event.isComposing || event.repeat ||
				event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
			if (event.target instanceof Element && event.target.closest("a, button, input, textarea, select, [contenteditable], [role=button], [role=dialog]")) return;
			if (!link.current || !isInteractionScopeEligible(link.current, controller)) return;
			event.preventDefault();
			link.current.click();
		};
		window.addEventListener("keydown", enter);
		return () => window.removeEventListener("keydown", enter);
	}, [controller]);
	const phase = session.kind === "practice" ? "Practice" : { probe: "Probing", plan: "Planning", teach: "Teaching" }[session.phase];
	return (
		<section className="desk-pane desk-resume">
			<div className="desk-phase">{course && <span>{course.code}</span>}{phase}{plan && ` · step ${plan.currentIndex + 1} of ${plan.count}`}</div>
			<h2>{session.title}</h2>
			{checks && <p>{checks.right} of {checks.total} checks right</p>}
			{plan && <Route session={session} />}
			<div className="desk-wait">
				{(lastQuestion || session.pendingProblem || session.pendingQuestion) && <div>
					<small>Waiting for you · {session.pendingProblem ? "a practice problem" : "a question from the tutor"}</small>
					{lastQuestion && <WaitingQuestion question={lastQuestion} />}
				</div>}
				<Link ref={link} prefetch={false} href={"/chat/" + session.id} aria-keyshortcuts="Enter">
					Continue <kbd aria-hidden="true">↵</kbd>
				</Link>
			</div>
		</section>
	);
}

export function HomeDesk({ session, loading, progress, picking, selection, onSelect, onClose }: {
	session?: ChatListItem; loading: boolean; progress?: Progress;
	picking: boolean; selection: ReadonlySet<string>; onSelect: (nodes: { id: string; name: string; statement: string }[]) => void; onClose: () => void;
}) {
	const [graph, setGraph] = useState<GraphSnapshot | null>(null);
	useEffect(() => {
		let live = true;
		void studentGraph().then(data => { if (live) setGraph(data); });
		return () => { live = false; };
	}, []);
	const course = session?.course;
	return (
		<>
			{session ? <>
				{graph && <MapTexture graph={graph} />}
				<div className="desk-grid">
					<div className="desk-hello">
						<h1>Back to <span>({session.plan?.current ?? session.title})</span>.</h1>
						<p>Last studied <time dateTime={session.updatedAt}>{studyTime(session.updatedAt, new Date())}</time>
							{course && ` · ${course.code} ${course.title}`}</p>
					</div>
					<Resume session={session} />
					<OtherSessions current={session.id} />
					<div className="desk-side">
						{graph && <WarmUp graph={graph} />}
						{progress && <Outcomes progress={progress} code={course?.code} />}
					</div>
				</div>
			</> : !loading && <div className="desk-start">
				<h1>What do you want to learn?</h1>
				<p>Your tutor checks what you know and guides you through the next steps.</p>
			</div>}
			{picking && <ChainPicker open selectMode nodes={graph?.propositions ?? []} chains={graph?.chains ?? []}
				sessions={graph?.sessions ?? {}} fileSources={graph?.fileSources ?? {}} onClose={onClose} controlledSelection={selection}
				onSelectionChange={ids => onSelect(graph?.propositions.filter(node => ids.has(node.id)).map(({ id, name, statement }) => ({ id, name, statement })) ?? [])} />}
		</>
	);
}
