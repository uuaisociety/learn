"use client";

/**
 * The interactive tutorial (plan §8.1 item 5): a guided three-minute mini-lesson
 * on the app's real components (the session, its question dock, plan, side
 * questions and session controls, the knowledge map, a practice session), fed
 * by the scripted transport (./transport.ts), so it calls no AI and changes
 * nothing of the student's. A light coach card walks through the steps: short
 * text, Back and Next, Skip tour at any time. A spotlight (a Society Red ring,
 * the rest of the page dimmed) glides to each step's target. Only the step number is kept in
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
import { discardUploads, UploadContext, type UploadSource } from "@/components/hosted-upload";
import { beginScriptedGraph } from "@/components/hosted/student-graph";
import { prefersLiteMotion, watchFrames } from "@/components/hosted/boot/paint";
import { LESSON_TITLE, PRACTICE_CHAT_ID, PRACTICE_TITLE, TEACHING_ID, TUTORIAL_CHAT_ID, type TutorialScript } from "@/lib/tutorial-lesson";
import { DEFAULT_TIMING, installTutorialFetch, refreshSessionList, TutorialServer, type TeachStage, type TutorialSignal, type TutorialTiming } from "./transport";

export const TOUR_STEP_KEY = "uuais.tutorial.step";
const PAGE = "/tutorial";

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
	{ id: "welcome", scene: "lesson", stage: "opening", target: '[data-testid="tour-coach"]', title: "A three-minute tour",
		body: "Try the learning loop on one question: why is the sky blue?" },
	{ id: "probe", scene: "lesson", stage: "opening", target: '[data-testid="question-dock"]', title: "First, the tutor asks what you know",
		body: "Every lesson starts here, so the tutor begins at your level.",
		task: "Pick an answer below." },
	{ id: "plan", scene: "lesson", stage: "plan", target: '[data-testid="plan-chip"]', title: "Then it plans your lesson",
		body: "One box per idea, with arrows for what builds on what. Your current step is highlighted.",
		task: "Open Plan at the top, then close it with Esc." },
	{ id: "predict", scene: "lesson", stage: "plan", target: '[data-testid="question-dock"]', title: "Predict, and say how sure you are",
		body: "Guessing before the explanation helps it stick. How sure you are tells the tutor where to focus.",
		task: "Answer, set how sure you are, and submit." },
	{ id: "side", scene: "lesson", stage: "taught", target: `[data-testid="side-conversation-button"][data-side-segment-id="${TEACHING_ID}"]`, title: "Ask about anything you read",
		body: "Side questions keep the lesson where it was.",
		task: "Select a word, such as \u201cscattering\u201d, and choose Ask." },
	{ id: "graph", scene: "graph", title: "Your knowledge map grows",
		body: "After each part of a lesson, its ideas join your map, linked by what follows from what. The map stays when sessions are deleted." },
	{ id: "practice", scene: "practice", target: '[data-testid="practice-dock"]', title: "Practise what you've learned",
		body: "Practice sets problems on ideas from your map. Write out your working: the tutor reads it, not just the answer.",
		task: "Write a first thought and send it." },
	{ id: "upload", scene: "lesson", stage: "taught", target: '[data-testid="upload-button"]', title: "Bring your own material",
		body: "Attach a PDF, an image or a text file. The tutor keeps the readable text and the original file is deleted. Upload only material you have the right to share.",
		task: "Try it. In the tour, the file stays on your device." },
	{ id: "keep", scene: "lesson", stage: "taught", target: `[data-session-id="${TUTORIAL_CHAT_ID}"]`, title: "Keep the sessions you need",
		body: "Sessions are deleted after 30 days without use. In the last week they turn orange in the sidebar. Pin one to keep it; export it from its right-click menu. Your knowledge map always stays." },
	{ id: "finish", scene: "lesson", stage: "taught", title: "You're ready", body: "" },
];

const DONE = "Done.";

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
	if (handover?.kind === "course") return { body: `Your first lesson: ${handover.enrolment.title}. You can edit the opening message first.`, action: "Start my first lesson" };
	if (handover?.kind === "choose") return { body: "Choose the course you're studying.", action: "Choose a course" };
	return { body: "Ask about anything you're studying, or pick a UU course in My courses.", action: "Go to the home page" };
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
		const endScriptedGraph = beginScriptedGraph();
		const uninstall = installTutorialFetch(server);
		// The sidebar lists the tour's lesson while the tour runs.
		refreshSessionList();
		const restore = () => {
			uninstall();
			endScriptedGraph();
			refreshSessionList();
		};
		const first = savedStep();
		const stage = TOUR_STEPS[first]!.stage;
		if (stage) server.setTeachStage(stage);
		setStep(first);
		setPhase("tour");
		// Children unmount after this cleanup; their last requests still meet the tour.
		return () => { setTimeout(restore, 0); };
	}, [server, ended]);
	useEffect(() => () => {
		discardUploads(TUTORIAL_CHAT_ID);
		discardUploads(PRACTICE_CHAT_ID);
	}, []);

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
			discardUploads(id);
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

	const uploads = useMemo<UploadSource>(() => ({ upload: (_chatId, file, signal) => server.upload(file).then(ready => { if (!signal?.aborted) markDone("upload"); return ready; }) }), [server, markDone]);
	const connect = useCallback(() => server.openSource(), [server]);

	if (phase === "done") return <HandoverScreen handover={handover} dialog={dialog} setDialog={setDialog} onHome={() => router.push("/")} onStarted={target => router.push(target)} />;
	if (phase === "loading") return <div data-page-frame="" className="h-dvh" aria-busy="true" />;
	const current = TOUR_STEPS[step]!;
	return <ServerEventsProvider connect={connect}>
			<UploadContext.Provider value={uploads}>
				<div data-tour-scene={current.scene} className="contents">
					{current.scene === "lesson" && <Chat key={`lesson-${epoch}`} chatId={TUTORIAL_CHAT_ID} title={LESSON_TITLE} kind="teach"
						initialMessages={server.messages(TUTORIAL_CHAT_ID)} initialConfigured pagePath={PAGE} />}
					{current.scene === "practice" && <Chat key="practice" chatId={PRACTICE_CHAT_ID} title={PRACTICE_TITLE} kind="practice"
						initialMessages={server.messages(PRACTICE_CHAT_ID)} initialConfigured pagePath={PAGE} />}
					{current.scene === "graph" && <GraphScene server={server} />}
				</div>
				<CoachCard step={step} done={done.has(current.id)} handover={handover} onBack={() => go(step - 1)} onNext={next} onSkip={finish} />
				<Spotlight selector={current.target ?? null} />
			</UploadContext.Provider>
	</ServerEventsProvider>;
}

// ── Scenes ──────────────────────────────────────────────────────────────────────

function GraphScene({ server }: { server: TutorialServer }) {
	const [grown, setGrown] = useState(() => server.graphGrown());
	useEffect(() => server.subscribe(signal => {
		if (signal.type === "graph-grown") setGrown(true);
	}), [server]);
	return <div data-page-frame="" className="flex h-dvh min-w-0 flex-col">
		<TopBar>
			<h1 className="min-w-0 truncate font-title text-3xl tracking-tight">Knowledge map</h1>
			<div className="min-w-4 flex-1" aria-hidden="true" />
		</TopBar>
		<div data-testid="tour-graph" className="relative min-h-0 flex-1">
			<main className="absolute inset-0"><GraphView tutorialGrown={grown} /></main>
		</div>
	</div>;
}

// ── The coach card ──────────────────────────────────────────────────────────────

/** The motion tier for this tab: "lite" under reduced motion or after slow frames
 *  (components/hosted/boot/paint.ts), else "full". */
function useMotionTier() {
	const [lite, setLite] = useState(false);
	useEffect(() => { if (prefersLiteMotion()) setLite(true); }, []);
	// The first run is the page arriving (hydration, the lesson's first render):
	// long frames there say nothing about the device, so only later steps count.
	const arrived = useRef(false);
	const watch = useCallback((ms: number) => {
		if (!arrived.current) { arrived.current = true; return () => {}; }
		return lite ? () => {} : watchFrames(ms, () => setLite(true));
	}, [lite]);
	return { tier: lite ? "lite" as const : "full" as const, watch };
}

function CoachCard({ step, done, handover, onBack, onNext, onSkip }: {
	step: number; done: boolean; handover: Handover | null; onBack: () => void; onNext: () => void; onSkip: () => void;
}) {
	const current = TOUR_STEPS[step]!;
	const heading = useRef<HTMLHeadingElement>(null);
	const last = current.id === "finish";
	const ending = finishText(handover);
	const { tier, watch } = useMotionTier();
	// Each step's heading takes focus, so keyboard and screen-reader users start there.
	useEffect(() => { heading.current?.focus({ preventScroll: true }); }, [step]);
	useEffect(() => watch(600), [step, watch]);
	return <section data-testid="tour-coach" data-motion={tier} aria-labelledby="tour-title" aria-describedby="tour-body"
		// Phones: under the top bar. Tablets: top right. Wide screens, where the sidebar
		// is open: over its lower part, clear of the lesson, the dock and side questions.
		className={cn("uuais-coach fixed z-40 flex flex-col gap-2 rounded-xl border bg-card p-4 text-card-foreground shadow-lg",
			"top-[4.25rem] left-2 w-[calc(100vw-1rem)] sm:left-auto sm:right-4 sm:w-[22rem]",
			"lg:top-auto lg:right-auto lg:bottom-4 lg:left-3 lg:w-[16.75rem]")}>
		<p className="m-0 text-xs font-medium uppercase tracking-wide text-muted-foreground">
			Tour · step {step + 1} of {TOUR_STEPS.length}
		</p>
		{/* The step's words cross-fade in; keyed so each step arrives fresh. */}
		<div key={step} className="uuais-coach-step flex flex-col gap-2">
			<h2 id="tour-title" ref={heading} tabIndex={-1} className="m-0 text-base font-semibold leading-snug outline-none">{current.title}</h2>
			<p id="tour-body" className="m-0 text-sm leading-relaxed">{last ? ending.body : current.body}</p>
			{current.task && <p className={cn("m-0 text-sm leading-relaxed", done ? "font-medium text-success" : "text-muted-foreground")} aria-live="polite">
				{done ? DONE : <><span className="font-medium text-foreground">Try it: </span>{current.task}</>}
			</p>}
		</div>
		{/* Progress: each segment fills from the left as its step arrives. */}
		<ol aria-hidden="true" className="m-0 mt-1 flex list-none gap-1 p-0">
			{TOUR_STEPS.map((s, i) => <li key={s.id} className="h-1 flex-1 overflow-hidden rounded-full bg-foreground/12">
				<span data-filled={i <= step ? "" : undefined} className="uuais-coach-fill block h-full w-full origin-left rounded-full bg-foreground" />
			</li>)}
		</ol>
		<div className="mt-1 flex items-center gap-1.5">
			{!last && <Button variant="ghost" size="sm" onClick={onSkip}>Skip tour</Button>}
			<div className="flex-1" />
			<Button variant="outline" size="sm" disabled={step === 0} onClick={onBack}>Back</Button>
			<Button size="sm" data-testid="tour-next" disabled={last && !handover} onClick={onNext}>{last ? ending.action : "Next"}</Button>
		</div>
	</section>;
}

type Box = { top: number; left: number; width: number; height: number };

/** A question folds into a bar while the student reads further up. Its form
 *  stays in the page, hidden and out of place, so it must not be ringed. */
const folded = (element: Element) => getComputedStyle(element).visibility === "hidden";
const FOLDED_BAR = '[data-testid="question-dock-bar"], [data-testid="practice-dock-bar"]';

/** Where the element sits on screen; null when it is missing or out of view
 *  (a closed sidebar, a scene that hasn't drawn it yet). */
function boxOf(selector: string): Box | null {
	const element = document.querySelector(selector);
	if (!element || folded(element)) return null;
	const r = element.getBoundingClientRect();
	if (r.width < 2 || r.height < 2 || r.right <= 0 || r.bottom <= 0 || r.left >= window.innerWidth || r.top >= window.innerHeight) return null;
	if (element.closest('[aria-hidden="true"], [inert]')) return null;
	return { top: r.top, left: r.left, width: r.width, height: r.height };
}

/**
 * The spotlight: a Society Red ring around the element a step talks about, with
 * the rest of the page dimmed a little (the ring's own wide shadow, so there is
 * one cheap layer and nothing to click through). Between steps it glides to the
 * next target; with no target it fades out. It follows layout changes and never
 * takes pointer events. Lite motion (reduced motion, slow frames): it fades only.
 */
function Spotlight({ selector }: { selector: string | null }) {
	const [box, setBox] = useState<Box | null>(null);
	const { tier, watch } = useMotionTier();
	const last = useRef<Box | null>(null);
	useEffect(() => {
		if (!selector) { setBox(null); return; }
		let scrolled = false;
		const measure = () => {
			if (!scrolled) {
				const element = document.querySelector(selector);
				if (element && folded(element)) {
					// The step is about this question: open it, as the student would.
					scrolled = true;
					document.querySelector<HTMLElement>(FOLDED_BAR)?.click();
				} else if (element) { scrolled = true; element.scrollIntoView?.({ block: "nearest", behavior: tier === "lite" || reducedMotion() ? "auto" : "smooth" }); }
			}
			const next = boxOf(selector) ?? (document.querySelector(selector) && boxOf(FOLDED_BAR));
			setBox(old => old && next && old.top === next.top && old.left === next.left && old.width === next.width && old.height === next.height ? old : next);
		};
		measure();
		const timer = setInterval(measure, 200);
		return () => clearInterval(timer);
	}, [selector, tier]);
	useEffect(() => watch(700), [selector, watch]);
	if (box) last.current = box;
	// Keep the last place while fading out, so the ring doesn't jump to the corner.
	const shown = box ?? last.current;
	if (!shown) return null;
	const pad = 4;
	return <div aria-hidden="true" data-testid={box ? "tour-ring" : undefined} data-motion={tier} data-on={box ? "" : undefined}
		className="uuais-spotlight pointer-events-none fixed top-0 left-0 z-30 rounded-lg"
		style={{ transform: `translate(${shown.left - pad}px, ${shown.top - pad}px)`, width: shown.width + pad * 2, height: shown.height + pad * 2 }}>
		{/* Keyed by target, so the ring settles in again at each step. */}
		<span key={selector ?? "none"} className="uuais-spot-ring" />
	</div>;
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
