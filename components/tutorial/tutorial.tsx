"use client";

/**
 * The interactive tutorial (plan §8.1 item 5): a guided three-minute mini-lesson
 * on the app's real components (the session, its question dock, plan, side
 * questions and session controls, the knowledge map, a practice session), fed
 * by the scripted transport (./transport.ts), so it calls no AI and changes
 * nothing of the student's. A light coach card walks through the steps: short
 * text, Back and Next, Skip tour at any time. Only the step number is kept in
 * this browser, so a reload resumes the tour. The last step hands over to the
 * student's first real lesson for the course they added, or to the Course
 * selector, or home.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { rightPanelLayouts } from "@/components/right-panel-layout";
import { clearOpeningPrompt } from "@/components/opening-prompt";
import { Chat } from "@/components/chat";
import { GraphView } from "@/components/graph-view";
import { ServerEventsProvider } from "@/components/server-events";
import { TopBar } from "@/components/top-bar";
import { Button } from "@/components/ui/button";
import { readCoursesState, latestEnrolment, StudyCourseDialog } from "@/components/course-selector";
import { cn } from "@/lib/utils";
import { SessionKeepContext, type SessionKeep, type SessionKeepSource } from "@/components/hosted-session-controls";
import { setPendingUpload, UploadContext, type UploadSource } from "@/components/hosted-upload";
import { MAP_SHAPE_KEY as SHAPE_KEY } from "@/components/hosted/map-shape";
import { forgetStudentGraph } from "@/components/hosted/student-graph";
import { LESSON_TITLE, PRACTICE_CHAT_ID, PRACTICE_TITLE, TEACHING_ID, TUTORIAL_CHAT_ID, type TutorialScript } from "@/lib/tutorial-lesson";
import { DEFAULT_TIMING, installTutorialFetch, TutorialServer, type TeachStage, type TutorialSignal, type TutorialTiming } from "./transport";

export const TOUR_STEP_KEY = "uuais.tutorial.step";
const PAGE = "/tutorial";
const DAY = 86_400_000;

type Scene = "lesson" | "graph" | "practice";
type Handover = { kind: "course"; enrolment: NonNullable<ReturnType<typeof latestEnrolment>> } | { kind: "choose" } | { kind: "home" };

export interface TourStep {
	id: "welcome" | "probe" | "plan" | "predict" | "side" | "graph" | "practice" | "upload" | "keep" | "finish";
	title: string;
	body: string;
	/** What the student can try; Next does it for them. */
	task?: string;
	scene: Scene;
	/** The lesson's stage on this step (the record the session shows). */
	stage?: TeachStage;
	/** The element the ring points at. */
	target?: string;
}

export const TOUR_STEPS: TourStep[] = [
	{ id: "welcome", scene: "lesson", stage: "opening", title: "Welcome! Here's a three-minute tour",
		body: "You'll try the real learning loop on a short topic: why the sky is blue. It's a practice run, so nothing is saved and no AI is used. Move with Next and Back, and leave any time with Skip tour." },
	{ id: "probe", scene: "lesson", stage: "opening", target: '[data-testid="question-dock"]', title: "First, the tutor asks what you know",
		body: "Every lesson starts like this, so the tutor can begin at your level instead of repeating what you already know.",
		task: "Pick an answer below, or press Next." },
	{ id: "plan", scene: "lesson", stage: "plan", target: '[data-testid="plan-chip"]', title: "Then it plans your lesson",
		body: "The tutor maps the route: one box per idea, with arrows for what builds on what. The plan also appears in the lesson, with your current step highlighted.",
		task: "Open the full plan with Plan at the top, and close it again with × or Esc." },
	{ id: "predict", scene: "lesson", stage: "plan", target: '[data-testid="question-dock"]', title: "Predict, and say how sure you are",
		body: "Some questions come before the explanation. Guessing first, and saying honestly how sure you are, helps the explanation stick and shows the tutor where to focus.",
		task: "Choose an answer, set how sure you are, then submit. Or press Next." },
	{ id: "side", scene: "lesson", stage: "taught", target: `[data-testid="side-conversation-button"][data-side-segment-id="${TEACHING_ID}"]`, title: "Ask about anything you read",
		body: "Curious about a word or a step? Ask on the side. The main lesson keeps its place.",
		task: "Select a few words, such as \u201cscattering\u201d, and choose Ask. Or use the question button beside the explanation." },
	{ id: "graph", scene: "graph", title: "Your knowledge map grows",
		body: "After each part of a lesson, what you learned is added to your map: ideas as dots, joined by how they follow from each other. Your map stays yours, even after old sessions are deleted." },
	{ id: "practice", scene: "practice", target: '[data-testid="practice-dock"]', title: "Practise what you've learned",
		body: "Practice sessions give you problems on ideas from your map. Think out loud in the box: the tutor reads your working, not just your answer. Start one from Practice in the sidebar, or from a course.",
		task: "Write a first thought and send it, or press Next." },
	{ id: "upload", scene: "lesson", stage: "taught", target: '[data-testid="upload-button"]', title: "Bring your own material",
		body: "Use the paperclip to add a PDF, an image or a text file to your next message. It's read straight away and then the original file is deleted: only the readable text is kept, with the session. Only upload material you have the right to share.",
		task: "Try it. In this tour, the file never leaves your device." },
	{ id: "keep", scene: "lesson", stage: "taught", target: '[data-testid="session-keep"]', title: "Keep a session, or save a copy",
		body: "A session you haven't used for 30 days is deleted. In its last week you'll see a countdown, like this one. Press Keep to hold on to it, or Export to download it. Your knowledge map always stays." },
	{ id: "finish", scene: "lesson", stage: "taught", title: "You're ready", body: "" },
];

const DONE = "Nice. Press Next when you're ready.";

function savedStep(): number {
	try {
		const value = Number(localStorage.getItem(TOUR_STEP_KEY));
		return Number.isInteger(value) && value >= 0 && value < TOUR_STEPS.length ? value : 0;
	} catch { return 0; }
}
function saveStep(step: number | null) {
	try { if (step === null) localStorage.removeItem(TOUR_STEP_KEY); else localStorage.setItem(TOUR_STEP_KEY, String(step)); } catch { /* private mode */ }
}
const reducedMotion = () => typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

export function finishText(handover: Handover | null): { body: string; action: string } {
	if (handover?.kind === "course") return { body: `Your first real lesson will be on ${handover.enrolment.title}. You can change the opening message before it starts.`, action: "Start my first lesson" };
	if (handover?.kind === "choose") return { body: "Next, choose the course you want to study. You can add more courses later.", action: "Choose a course" };
	return { body: "Start your first lesson from the home page: ask about anything you're studying, or open the Course selector to pick a UU course.", action: "Go to the home page" };
}

export function TutorialScreen({ script, chooseCourse, timing = DEFAULT_TIMING }: { script: TutorialScript; chooseCourse: boolean; timing?: TutorialTiming }) {
	const router = useRouter();
	const [server] = useState(() => new TutorialServer(script, timing));
	const [phase, setPhase] = useState<"loading" | "tour" | "done">("loading");
	const [step, setStep] = useState(0);
	const [epoch, setEpoch] = useState(0);
	const [done, setDone] = useState<ReadonlySet<string>>(() => new Set());
	const [handover, setHandover] = useState<Handover | null>(null);
	const [dialog, setDialog] = useState(false);
	const stepRef = useRef(step); stepRef.current = step;

	// Install the scripted transport before any tour component can make a request.
	const ended = phase === "done";
	useLayoutEffect(() => {
		if (ended) return;
		// The recall card's cached map and the loading screen's stored map shape belong
		// to the student: the tour's scripted map must not replace either.
		forgetStudentGraph();
		let shape: string | null = null;
		try { shape = localStorage.getItem(SHAPE_KEY); } catch { /* private mode */ }
		const uninstall = installTutorialFetch(server);
		const restore = () => {
			uninstall();
			forgetStudentGraph();
			try { if (shape === null) localStorage.removeItem(SHAPE_KEY); else localStorage.setItem(SHAPE_KEY, shape); } catch { /* private mode */ }
		};
		const first = savedStep();
		const stage = TOUR_STEPS[first]!.stage;
		if (stage) server.setTeachStage(stage);
		setStep(first);
		setPhase("tour");
		// Children unmount after this cleanup; their last requests still meet the tour.
		return () => { setTimeout(restore, 0); };
	}, [server, ended]);
	useEffect(() => () => setPendingUpload(TUTORIAL_CHAT_ID, undefined), []);

	// Where the tour hands over: the course the student added last, else the Course selector or home.
	useEffect(() => {
		const controller = new AbortController();
		readCoursesState(controller.signal).then(state => {
			const enrolment = latestEnrolment(state);
			setHandover(enrolment ? { kind: "course", enrolment } : chooseCourse ? { kind: "choose" } : { kind: "home" });
		}, () => { if (!controller.signal.aborted) setHandover(chooseCourse ? { kind: "choose" } : { kind: "home" }); });
		return () => controller.abort();
	}, [chooseCourse]);

	const go = useCallback((next: number) => {
		const target = TOUR_STEPS[next];
		if (!target) return;
		if (target.stage && server.teachStage !== target.stage) {
			server.setTeachStage(target.stage);
			setEpoch(e => e + 1);
		}
		if (target.id === "graph") { server.resetGraph(); setTimeout(() => server.growGraph(), 900); }
		// The side question has had its moment: close it so it doesn't cover later steps.
		if (TOUR_STEPS[stepRef.current]?.id === "side" && target.id !== "side")
			document.querySelector<HTMLElement>('[aria-label="Close side conversation"]')?.click();
		setStep(next);
		saveStep(next);
	}, [server]);
	const markDone = useCallback((id: TourStep["id"]) => setDone(old => old.has(id) ? old : new Set(old).add(id)), []);

	// The student did the step's task: note it, and move on when the lesson moved on.
	useEffect(() => server.subscribe((signal: TutorialSignal) => {
		const current = TOUR_STEPS[stepRef.current]!.id;
		if (signal.type === "settled" && signal.chatId === TUTORIAL_CHAT_ID) {
			if (current === "probe" && server.teachStage === "plan") go(stepRef.current + 1);
			else if (current === "predict" && server.teachStage === "taught") go(stepRef.current + 1);
		}
		if (signal.type === "side-answered") markDone("side");
		if (signal.type === "practised") markDone("practice");
		if (signal.type === "sent" && signal.uploadId) markDone("upload");
	}), [server, go, markDone]);

	const finish = useCallback(() => {
		saveStep(null);
		// The panel store caches all session keys in one localStorage record.
		// Remove only the two scripted views through its live store.
		for (const id of [TUTORIAL_CHAT_ID, PRACTICE_CHAT_ID]) {
			rightPanelLayouts(document).update(["session", id], () => ({ entries: [], active: null, recent: [], visible: false }));
			clearOpeningPrompt(id);
			setPendingUpload(id, undefined);
		}
		setPhase("done");
		if (handover?.kind === "course") setDialog(true);
		else router.push((handover?.kind ?? (chooseCourse ? "choose" : "home")) === "choose" ? "/courses" : "/");
	}, [handover, router, chooseCourse]);

	const next = () => {
		const current = TOUR_STEPS[step]!;
		if (current.id === "finish") return finish();
		// Pressing Next does the step's task for the student.
		// (A question the student already asked, even one still being answered, counts.)
		if (current.id === "side" && !done.has("side") && !server.sideThreads().length) {
			server.answerSideQuestion();
			setTimeout(() => document.querySelector<HTMLElement>(`[data-testid="side-conversation-button"][data-side-segment-id="${TEACHING_ID}"]`)?.click(), 50);
			markDone("side");
			return;
		}
		go(step + 1);
	};

	const keep = useMemo(() => tourKeepSource(server), [server]);
	const uploads = useMemo<UploadSource>(() => ({ upload: (_chatId, file) => server.upload(file).then(ready => { markDone("upload"); return ready; }) }), [server, markDone]);
	const connect = useCallback(() => server.openSource(), [server]);

	if (phase === "done") return <HandoverScreen handover={handover} dialog={dialog} setDialog={setDialog} onHome={() => router.push("/")} onStarted={target => router.push(target)} />;
	if (phase === "loading") return <div data-page-frame="" className="h-dvh" aria-busy="true" />;
	const current = TOUR_STEPS[step]!;
	return <ServerEventsProvider connect={connect}>
		<SessionKeepContext.Provider value={keep}>
			<UploadContext.Provider value={uploads}>
				<div data-tour-scene={current.scene} className="contents">
					{current.scene === "lesson" && <Chat key={`lesson-${epoch}`} chatId={TUTORIAL_CHAT_ID} title={LESSON_TITLE} kind="teach"
						initialMessages={server.messages(TUTORIAL_CHAT_ID)} initialConfigured pagePath={PAGE} />}
					{current.scene === "practice" && <Chat key="practice" chatId={PRACTICE_CHAT_ID} title={PRACTICE_TITLE} kind="practice"
						initialMessages={server.messages(PRACTICE_CHAT_ID)} initialConfigured pagePath={PAGE} />}
					{current.scene === "graph" && <GraphScene server={server} />}
				</div>
				<CoachCard step={step} done={done.has(current.id)} handover={handover} onBack={() => go(step - 1)} onNext={next} onSkip={finish} />
				{current.target && <TargetRing key={`${current.id}-${epoch}`} selector={current.target} />}
			</UploadContext.Provider>
		</SessionKeepContext.Provider>
	</ServerEventsProvider>;
}

/** The scripted session's countdown, Keep and Export: five days left, all local. */
export function tourKeepSource(server: TutorialServer, now = Date.now()): SessionKeepSource {
	let keep: SessionKeep = { pinned: false, expiresAt: new Date(now + 5 * DAY - 3_600_000).toISOString(), warnAt: new Date(now - 2 * DAY).toISOString() };
	const unpinned = keep;
	return {
		read: async () => keep,
		setPinned: async (_chatId, pinned) => { keep = pinned ? { pinned: true, expiresAt: null, warnAt: null } : unpinned; return keep; },
		exportSession: () => {
			const url = URL.createObjectURL(new Blob([server.markdown()], { type: "text/markdown" }));
			const a = document.createElement("a");
			a.href = url;
			a.download = "why-is-the-sky-blue.md";
			document.body.appendChild(a);
			a.click();
			a.remove();
			setTimeout(() => URL.revokeObjectURL(url), 1000);
		},
	};
}

// ── Scenes ──────────────────────────────────────────────────────────────────────

const CAMERA_KEY = "lh.graph.camera.v1";

function GraphScene({ server }: { server: TutorialServer }) {
	// The map fits its view once, when it opens; after the lesson's new ideas arrive,
	// open it again so they are all in view.
	const [grown, setGrown] = useState(() => server.graphGrown());
	useEffect(() => server.subscribe(signal => {
		if (signal.type !== "graph-grown") return;
		try { localStorage.removeItem(CAMERA_KEY); } catch { /* private mode */ }
		setTimeout(() => setGrown(true), 600);
	}), [server]);
	// The map remembers its camera in this browser; the tour's map must not move the student's.
	useLayoutEffect(() => {
		let saved: string | null = null;
		try { saved = localStorage.getItem(CAMERA_KEY); localStorage.removeItem(CAMERA_KEY); } catch { /* private mode */ }
		const restore = () => { try { if (saved === null) localStorage.removeItem(CAMERA_KEY); else localStorage.setItem(CAMERA_KEY, saved); } catch { /* private mode */ } };
		return () => { restore(); setTimeout(restore, 0); };
	}, []);
	return <div data-page-frame="" className="flex h-dvh min-w-0 flex-col">
		<TopBar>
			<h1 className="min-w-0 truncate font-title text-3xl tracking-tight">Knowledge map</h1>
			<div className="min-w-4 flex-1" aria-hidden="true" />
		</TopBar>
		<div data-testid="tour-graph" className="relative min-h-0 flex-1">
			<main className="absolute inset-0"><GraphView key={grown ? "after" : "before"} /></main>
		</div>
	</div>;
}

// ── The coach card ──────────────────────────────────────────────────────────────

function CoachCard({ step, done, handover, onBack, onNext, onSkip }: {
	step: number; done: boolean; handover: Handover | null; onBack: () => void; onNext: () => void; onSkip: () => void;
}) {
	const current = TOUR_STEPS[step]!;
	const heading = useRef<HTMLHeadingElement>(null);
	const last = current.id === "finish";
	const ending = finishText(handover);
	// Each step's heading takes focus, so keyboard and screen-reader users start there.
	useEffect(() => { heading.current?.focus({ preventScroll: true }); }, [step]);
	return <section data-testid="tour-coach" aria-labelledby="tour-title" aria-describedby="tour-body"
		// Phones: under the top bar. Tablets: top right. Wide screens, where the sidebar
		// is open: over its lower part, clear of the lesson, the dock and side questions.
		className={cn("fixed z-40 flex flex-col gap-2 rounded-xl border bg-card p-4 text-card-foreground shadow-lg",
			"top-[4.25rem] left-2 w-[calc(100vw-1rem)] sm:left-auto sm:right-4 sm:w-[22rem]",
			"lg:top-auto lg:right-auto lg:bottom-4 lg:left-3 lg:w-[16.75rem]")}>
		<p className="m-0 text-xs font-medium uppercase tracking-wide text-muted-foreground">
			Tour · step {step + 1} of {TOUR_STEPS.length}
		</p>
		<h2 id="tour-title" ref={heading} tabIndex={-1} className="m-0 text-base font-semibold leading-snug outline-none">{current.title}</h2>
		<p id="tour-body" className="m-0 text-sm leading-relaxed">{last ? ending.body : current.body}</p>
		{current.task && <p className={cn("m-0 text-sm leading-relaxed", done ? "text-success" : "text-muted-foreground")} aria-live="polite">
			{done ? DONE : <><span className="font-medium text-foreground">Try it: </span>{current.task}</>}
		</p>}
		<ol aria-hidden="true" className="m-0 flex list-none gap-1 p-0">
			{TOUR_STEPS.map((s, i) => <li key={s.id} className={cn("h-1 flex-1 rounded-full", i <= step ? "bg-primary" : "bg-muted")} />)}
		</ol>
		<div className="mt-1 flex items-center gap-1.5">
			{!last && <Button variant="ghost" size="sm" onClick={onSkip}>Skip tour</Button>}
			<div className="flex-1" />
			<Button variant="outline" size="sm" disabled={step === 0} onClick={onBack}>Back</Button>
			<Button size="sm" data-testid="tour-next" disabled={last && !handover} onClick={onNext}>{last ? ending.action : "Next"}</Button>
		</div>
	</section>;
}

/** A ring around the element a step talks about. It follows layout changes and
 *  never takes pointer events. Motion is off under reduced motion. */
function TargetRing({ selector }: { selector: string }) {
	const [rect, setRect] = useState<{ top: number; left: number; width: number; height: number } | null>(null);
	useEffect(() => {
		let scrolled = false;
		const measure = () => {
			const element = document.querySelector(selector);
			if (!element) { setRect(null); return; }
			if (!scrolled) { scrolled = true; element.scrollIntoView?.({ block: "nearest", behavior: reducedMotion() ? "auto" : "smooth" }); }
			const r = element.getBoundingClientRect();
			setRect(old => old && old.top === r.top && old.left === r.left && old.width === r.width && old.height === r.height ? old : { top: r.top, left: r.left, width: r.width, height: r.height });
		};
		measure();
		const timer = setInterval(measure, 200);
		return () => clearInterval(timer);
	}, [selector]);
	if (!rect || !rect.width) return null;
	return <div aria-hidden="true" data-testid="tour-ring" className="pointer-events-none fixed z-30 rounded-lg ring-2 ring-primary ring-offset-2 ring-offset-background motion-safe:transition-all motion-safe:duration-200"
		style={{ top: rect.top - 2, left: rect.left - 2, width: rect.width + 4, height: rect.height + 4 }} />;
}

// ── After the tour ──────────────────────────────────────────────────────────────

function HandoverScreen({ handover, dialog, setDialog, onHome, onStarted }: {
	handover: Handover | null; dialog: boolean; setDialog: (open: boolean) => void; onHome: () => void; onStarted: (target: string) => void;
}) {
	if (handover?.kind !== "course") return <div data-page-frame="" className="h-dvh" aria-busy="true" />;
	return <div data-page-frame="" className="flex h-dvh items-center justify-center p-4">
		<section aria-labelledby="tour-end" className="flex max-w-md flex-col gap-3 rounded-xl border bg-card p-5 shadow-sm">
			<h1 id="tour-end" className="m-0 text-lg font-semibold">The tour is done</h1>
			<p className="m-0 text-sm leading-relaxed">Your first real lesson is on {handover.enrolment.title}.</p>
			<div className="flex flex-wrap gap-1.5">
				<Button onClick={() => setDialog(true)}>Start my first lesson</Button>
				<Button variant="ghost" onClick={onHome}>Go to the home page</Button>
			</div>
		</section>
		{dialog && <StudyCourseDialog enrolment={handover.enrolment} onClose={() => setDialog(false)} onStarted={onStarted} />}
	</div>;
}
