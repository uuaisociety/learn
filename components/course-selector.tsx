"use client";

/**
 * Hosted Course selector: the native port of the Course selector plugin's view
 * (plugins/course-selector/src/{main,pages,shell}.ts), which cannot run in hosted
 * mode. Search courses and school syllabi, keep "My courses" with outcome progress,
 * read a syllabus, and start a lesson or practice session on it. Same copy and
 * behaviour as the plugin, built from the app's own components. Where the student
 * is stays in memory. An incoming transcript link uses a one-shot fragment,
 * and the course materials page keeps its fragment while it is open, so the
 * course never goes to the server in a URL.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { nextOpenOutcome, OutcomeMenu } from "./hosted/outcome-menu";
import { MaterialsCard, MaterialsPage, openMaterials } from "./hosted/materials";
import { MATERIALS_LINK } from "@/lib/hosted-materials";
import { useRouter } from "next/navigation";
import { HostDialog } from "@/components/host-dialog";
import { HostMarkdown } from "@/components/host-markdown";
import { useServerEvent, useServerResync } from "@/components/server-events";
import { clearOpeningPrompt } from "@/components/opening-prompt";
import { SessionStarter, sessionStartError } from "@/components/start-session";
import { TopBar } from "@/components/top-bar";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { hostedError } from "@/lib/hosted-errors";
import { cn } from "@/lib/utils";
import {
	cycleLabel,
	gradingLabel,
	hasBody,
	kindLabel,
	planLabel,
	moduleLines,
	parseRef,
	refKey,
	pick,
	requirementsText,
	schoolTitle,
	tag,
	termLabel,
	uncertainFields,
	type Outcome,
} from "@/plugins/course-selector/src/atlas.ts";
import { curriculumView, groupLabel, memberRow, type Selection } from "@/plugins/course-selector/src/curriculum.ts";
import type { Hit, SchoolView } from "@/plugins/course-selector/src/protocol.ts";
import type { ParentProgramme } from "@/plugins/course-selector/src/curriculum-files.ts";
import { budgetRanges, formatHours, type Hours } from "@/plugins/course-selector/src/budget.ts";
import type { CourseView, CoursesState } from "@/lib/hosted-courses.ts";

type Route = { page: "home" } | { page: "course"; ref: string; term?: string | null } | { page: "school"; ref: string } | { page: "materials"; ref: string };
type Scope = "all" | "university" | "school";
type SessionKind = "teaching" | "practice";

/** What a lesson is about. */
interface Subject {
	ref: string; // without term
	term: string | null;
	code: string;
	title: string;
	school: boolean;
	focus?: Outcome;
	/** Practise on the old exams the student added. */
	exams?: boolean;
}

class CourseRequestError extends Error {}

async function api<T>(operation: string, input?: unknown, signal?: AbortSignal): Promise<T> {
	const res = await fetch(`/api/hosted/courses/${operation}`, input === undefined
		? { cache: "no-store", signal }
		: { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input), signal });
	const body = await res.json().catch(() => null) as { error?: unknown } | null;
	if (!res.ok || body === null) {
		// Course validation messages are authored by the hosted handler. Other
		// failures may contain raw proxy or storage diagnostics.
		throw new CourseRequestError(res.status === 400 && typeof body?.error === "string"
			? body.error : hostedError(JSON.stringify(body)).message);
	}
	return body as T;
}
const errorText = (e: unknown) => (e instanceof CourseRequestError ? e.message : hostedError("").message);

export function courseSessionTitle(subject: Pick<Subject, "title" | "focus">) {
	return subject.focus?.text.trim() ? `${subject.title} · ${subject.focus.text.trim()}` : subject.title;
}

export function openingMessage(s: Subject, kind: SessionKind): string {
	const reference = tag(s.term ? `${s.ref}@${s.term}` : s.ref);
	const version = s.term ? ` valid from ${termLabel(s.term, "en")}` : "";
	let message: string;
	if (s.school)
		message =
			kind === "teaching"
				? `I'm studying ${s.title} (${s.code}). Help me learn its central content and reach its grading criteria. ${reference}`
				: `Give me practice problems in ${s.title} (${s.code}) at different grade levels (E, C and A). ${reference}`;
	else
		message =
			kind === "teaching"
				? `I'm studying ${s.title} (${s.code}). Help me learn it according to the syllabus${version}. ${reference}`
				: `Give me practice problems in ${s.title} (${s.code}) based on the syllabus's learning outcomes${version}. ${reference}`;
	if (s.exams && kind === "practice")
		message = `Give me practice problems in ${s.title} (${s.code}) like the ones on the old exams in my course materials. ${reference}`;
	if (s.focus)
		message += `\nFocus on learning outcome ${s.focus.id}: ${s.focus.text}`;
	return message;
}

// ── Shared state ────────────────────────────────────────────────────────────────

interface Shell {
	state: CoursesState | null;
	/** Run a backend operation that answers with the new state. */
	update: (operation: string, input?: unknown) => Promise<boolean>;
	go: (route: Route) => void;
	startLearning: (subject: Subject, kind: SessionKind) => void;
}

const SELECT = "h-9 max-w-full rounded-md border border-input bg-transparent px-3 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 dark:bg-input/30";
const H2 = "mt-6 mb-2 text-base font-semibold text-foreground";
const MUTED = "text-[0.8125rem] leading-snug text-muted-foreground";
const NOTICE = "my-3 rounded-lg border border-warning/45 px-3 py-2 text-[0.8125rem] leading-snug";
const ROW = "flex w-full flex-col gap-0.5 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring";
const CHIP = "inline-block rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground";
const LINK = "text-[0.8125rem] text-foreground underline underline-offset-4 hover:underline";

export function CourseSelectorScreen() {
	const router = useRouter();
	const [state, setState] = useState<CoursesState | null>(null);
	const [stateError, setStateError] = useState<string | null>(null);
	// Reads and mutations return the same state. A late refresh must not undo a newer change.
	const sequence = useRef(0);
	const update = useCallback(async (operation: string, input?: unknown) => {
		const request = ++sequence.current;
		try {
			const next = await api<CoursesState>(operation, input);
			if (request !== sequence.current) return true;
			setState(next);
			setStateError(null);
			return true;
		} catch (error) {
			if (request === sequence.current) setStateError(errorText(error));
			return false;
		}
	}, []);
	const refresh = useCallback(() => { void update("state"); }, [update]);
	useEffect(refresh, [refresh]);
	useServerEvent("plugin-message", event => { if (event.pluginId === "course-selector" && event.topic === "changed") refresh(); });
	useServerResync(refresh);
	// While the shared data is being indexed at startup, look again shortly.
	useEffect(() => {
		if (!state?.loading) return;
		const timer = setTimeout(refresh, 1500);
		return () => clearTimeout(timer);
	}, [state, refresh]);

	const [route, setRoute] = useState<Route>({ page: "home" });
	const routeNow = useRef(route);
	useEffect(() => { routeNow.current = route; }, [route]);
	const history = useRef<Route[]>([]);
	const scroller = useRef<HTMLDivElement>(null);
	const previousRoute = useRef(route);
	useEffect(() => {
		const previous = previousRoute.current;
		previousRoute.current = route;
		if (previous === route || (previous.page === "course" && route.page === "course" && previous.ref === route.ref)) return;
		scroller.current?.querySelector<HTMLElement>(route.page === "home" ? 'input[type="search"]' : "[data-course-back]")?.focus();
	}, [route]);
	const go = useCallback((next: Route) => {
		setRoute(current => {
			if (JSON.stringify(next) === JSON.stringify(current)) return current;
			// Changing the syllabus version of the same course is not a step to go back through.
			const sameCourse = next.page === "course" && current.page === "course" && next.ref === current.ref;
			if (!sameCourse) {
				history.current.push(current);
				if (history.current.length > 50) history.current.shift();
			}
			return next;
		});
		scroller.current?.scrollTo?.({ top: 0 });
	}, []);
	// A fragment stays out of HTTP requests and referrers. Consume it once,
	// then keep subsequent navigation entirely inside the selector.
	useEffect(() => {
		const hash = window.location?.hash;
		if (!hash?.startsWith("#atlas=") || !state || state.loading) return;
		const ref = parseRef(new URLSearchParams(hash.slice(1)).get("atlas"));
		window.history.replaceState(null, "", window.location.pathname + window.location.search);
		if (!ref) return;
		go(state.owners.some(owner => owner.id === `${ref.country}/${ref.owner}` && owner.national)
			? { page: "school", ref: refKey(ref) }
			: { page: "course", ref: refKey(ref), term: ref.term });
	}, [state, go]);
	// Opened from the course page or the sidebar, also when this page is already
	// open. Reload and the browser's Back button come here with the fragment.
	useEffect(() => {
		const linked = () => {
			const hash = window.location?.hash;
			return hash?.startsWith(MATERIALS_LINK) ? decodeURIComponent(hash.slice(MATERIALS_LINK.length)) : null;
		};
		const open = (event: Event) => {
			event.preventDefault(); // this page shows them itself
			const ref = (event as CustomEvent<string>).detail;
			// An entry of its own, so the browser's Back button returns to the course.
			if (linked() !== ref) window.history?.pushState(null, "", window.location.pathname + window.location.search + MATERIALS_LINK + encodeURIComponent(ref));
			go({ page: "materials", ref });
		};
		const restore = () => {
			const ref = linked();
			if (ref) return go({ page: "materials", ref });
			const shown = routeNow.current;
			if (shown.page !== "materials") return;
			setRoute(history.current.pop() ?? { page: "course", ref: shown.ref });
		};
		if (linked()) restore();
		window.addEventListener("uuais-materials", open);
		window.addEventListener("popstate", restore);
		return () => { window.removeEventListener("uuais-materials", open); window.removeEventListener("popstate", restore); };
	}, [go]);
	useEffect(() => {
		const { location } = window;
		const hash = route.page === "materials" ? MATERIALS_LINK + encodeURIComponent(route.ref) : "";
		if (location && location.hash !== hash && (hash || location.hash.startsWith(MATERIALS_LINK)))
			window.history.replaceState(null, "", location.pathname + location.search + hash);
	}, [route]);
	const back = history.current.length ? () => {
		const previous = history.current.pop();
		if (previous) setRoute(previous);
	} : null;

	const [starting, setStarting] = useState<{ subject: Subject; kind: SessionKind } | null>(null);
	const startLearning = useCallback((subject: Subject, kind: SessionKind) => setStarting({ subject, kind }), []);
	const shell: Shell = { state, update, go, startLearning };
	const [ui, setUi] = useState({ query: "", scope: "all" as Scope, owner: "" });

	const enrolment = route.page === "materials" ? state?.progress.enrolments.find(e => e.ref === route.ref) : undefined;
	const startFromMaterials = (ref: string, kind: SessionKind, exams: boolean) => {
		api<CourseView>("course", { ref, term: enrolment?.term ?? null }).then(view => {
			const marks = state?.progress.outcomes[view.term ? `${view.ref}@${view.term}` : view.ref] ?? {};
			const focus = kind === "teaching" ? nextOpenOutcome(view.syllabus?.learning_outcomes ?? [], marks) : undefined;
			startLearning({ ...courseSubject(view), ...(focus && { focus }), exams }, kind);
		}, error => setStateError(errorText(error)));
	};

	return <div data-page-frame="" className="flex h-dvh min-w-0">
		<div className="flex min-w-0 flex-1 flex-col">
			<TopBar>
				{route.page === "materials" && <span className="shrink-0 font-mono text-xs text-muted-foreground max-sm:hidden">{parseRef(route.ref)?.code}</span>}
				<h1 className={cn("min-w-0 truncate font-title text-3xl tracking-tight", route.page === "materials" && "max-sm:text-lg!")}>{route.page === "materials" ? "Course materials" : "My courses"}</h1>
				<div className="min-w-4 flex-1" aria-hidden="true" />
				{route.page === "materials" && <Button variant="ghost" size="sm" data-course-back="" onClick={() => {
					const previous = history.current.at(-1);
					if (previous?.page === "course" && previous.ref === route.ref) back!();
					else go({ page: "course", ref: route.ref, term: enrolment?.term });
				}}>Course page</Button>}
			</TopBar>
			{route.page === "materials" ? <>
				{stateError && <p role="alert" className="px-6 pt-3 text-[0.8125rem] text-destructive">{stateError}</p>}
				<MaterialsPage key={route.ref} course={route.ref} start={(kind, exams) => startFromMaterials(route.ref, kind, exams)} />
			</> : <div ref={scroller} data-hosted-course="" className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto">
				<div className="mx-auto box-border w-full max-w-[54rem] px-6 pt-4 pb-12 max-sm:px-4">
					{stateError && <p role="alert" className="text-[0.8125rem] text-destructive">{stateError}</p>}
					{route.page === "home" && <Home shell={shell} ui={ui} setUi={setUi} />}
					{route.page === "course" && <CoursePage key={route.ref} shell={shell} refId={route.ref} term={route.term ?? null} back={back ?? (() => go({ page: "home" }))} />}
					{route.page === "school" && <SchoolPage key={route.ref} shell={shell} refId={route.ref} back={back ?? (() => go({ page: "home" }))} />}
				</div>
			</div>}
		</div>
		{starting && <StartDialog subject={starting.subject} kind={starting.kind} materials={!!state?.materials?.[starting.subject.ref]} onClose={() => setStarting(null)}
			onStarted={target => { setStarting(null); router.push(target); }} />}
	</div>;
}

// ── Pieces ──────────────────────────────────────────────────────────────────────

function BackButton({ back }: { back: () => void }) {
	return <button type="button" data-course-back="" onClick={back} className="mb-2 min-h-6 text-[0.8125rem] text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring">
		← Back
	</button>;
}

function ProgressBar({ done, total, label }: { done: number; total: number; label: string }) {
	const pct = total ? Math.round((done / total) * 100) : 0;
	return <div role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={total} aria-valuenow={done}
		className="relative h-1.5 w-full max-w-80 overflow-hidden rounded-full bg-foreground/10">
		<span className="absolute inset-y-0 left-0 rounded-full bg-success" style={{ width: `${pct}%` }} />
	</div>;
}

function Section({ title, open = true, children }: { title: string; open?: boolean; children: ReactNode }) {
	return <details className="my-1" open={open}>
		<summary className={cn(H2, "mt-5 cursor-pointer")}>{title}</summary>
		{children}
	</details>;
}

function Markdown({ text }: { text: string }) {
	return <div className="text-[0.9375rem] leading-relaxed"><HostMarkdown text={text} /></div>;
}

function ExternalLink({ href, children }: { href: string; children: ReactNode }) {
	return <a className={LINK} href={href} target="_blank" rel="noopener noreferrer">{children}</a>;
}

/** Load with a status line, an error line with retry, then render. */
function useLoad<T>(load: () => Promise<T>, deps: unknown[]) {
	const [value, setValue] = useState<{ data?: T; error?: string }>({});
	const [attempt, setAttempt] = useState(0);
	useEffect(() => {
		let live = true;
		setValue({});
		load().then(data => live && setValue({ data }), error => live && setValue({ error: errorText(error) }));
		return () => { live = false; };
	}, [...deps, attempt]);
	return { ...value, retry: () => setAttempt(n => n + 1) };
}

function Loaded<T>({ result, children }: { result: ReturnType<typeof useLoad<T>>; children: (value: T) => ReactNode }) {
	if (result.error) return <>
		<p role="alert" className="my-2 text-[0.8125rem] text-destructive">{result.error}</p>
		<Button variant="outline" size="sm" onClick={result.retry}>Try again</Button>
	</>;
	if (result.data === undefined) return <p role="status" className={cn(MUTED, "py-4")}>Loading…</p>;
	return <>{children(result.data)}</>;
}

// ── Home ────────────────────────────────────────────────────────────────────────

function Home({ shell, ui, setUi }: { shell: Shell; ui: { query: string; scope: Scope; owner: string }; setUi: (ui: { query: string; scope: Scope; owner: string }) => void }) {
	const { state: s } = shell;
	const [hits, setHits] = useState<{ hits?: Hit[]; error?: string } | null>(null);
	const [query, setQuery] = useState(ui.query);
	const search = useRef<HTMLInputElement>(null);
	// A browser edit can precede React's change listener and the first state fetch.
	useLayoutEffect(() => {
		if (search.current) setQuery(search.current.value);
	}, []);
	useEffect(() => {
		const controller = new AbortController();
		setHits(null);
		const text = query.trim();
		const run = () => {
			setUi({ ...ui, query });
			if (!text) return setHits(null);
			api<Hit[]>("search", { query: text, scope: ui.scope, owner: ui.owner || undefined }, controller.signal).then(
				found => !controller.signal.aborted && setHits({ hits: found }),
				error => !controller.signal.aborted && setHits({ error: errorText(error) }),
			);
		};
		const timer = setTimeout(run, text === ui.query.trim() ? 0 : 200);
		return () => { clearTimeout(timer); controller.abort(); };
	}, [query, ui.scope, ui.owner]);
	const owners = useMemo(() => (s?.owners ?? []).filter(o => !o.national)
		.sort((a, b) => pick(a.name, "en").localeCompare(pick(b.name, "en"), "sv")), [s]);

	return <>
		<div className="mt-1 mb-3">
			{!s ? <p className={MUTED}>Loading…</p> : <>
				{s.source && <p className={MUTED}>{`Official syllabi from ${s.source.label}: ${s.source.counts.courses} courses at ${s.source.counts.institutions} ${s.source.counts.institutions === 1 ? "institution" : "institutions"}, ${s.source.counts.school} school syllabi.`}</p>}
				{s.loading && <p className={MUTED}>Loading data…</p>}
				{s.error && <p role="alert" className={NOTICE}>{s.error}</p>}
			</>}
		</div>
		<div className="my-3 flex flex-wrap gap-2">
			<input ref={search} type="search" aria-label="Search" value={query} onChange={event => setQuery(event.target.value)}
				placeholder="Search a code or name, e.g. 1MA013 or calculus"
				className={cn(SELECT, "min-w-0 flex-[1_1_18rem] placeholder:text-muted-foreground")} />
			<select aria-label="Scope" className={SELECT} value={ui.scope} onChange={event => setUi({ ...ui, query, scope: event.target.value as Scope })}>
				<option value="all">Everything</option>
				<option value="university">University courses</option>
				<option value="school">School syllabi</option>
			</select>
			<select aria-label="Institution" className={SELECT} value={ui.owner} onChange={event => setUi({ ...ui, query, owner: event.target.value })}>
				<option value="">All institutions</option>
				{owners.map(o => <option key={o.id} value={o.id}>{pick(o.name, "en")}</option>)}
			</select>
		</div>
		{query.trim()
			? hits?.error ? <p role="alert" className="my-2 text-[0.8125rem] text-destructive">{hits.error}</p>
				: hits?.hits && <HitList shell={shell} hits={hits.hits} />
			: <MyCourses shell={shell} />}
		<p className={cn(MUTED, "mt-8")}>Course data: course-atlas, CC BY-SA 4.0; source: UU syllabi.</p>
	</>;
}

function HitList({ shell, hits }: { shell: Shell; hits: Hit[] }) {
	if (!hits.length) return <p role="status" className="my-4 max-w-xl leading-normal text-muted-foreground">No matches.</p>;
	return <ul className="flex flex-col gap-0.5">
		{hits.map(h => {
			const school = h.kind.startsWith("school-");
			const meta = [
				h.code,
				pick(h.ownerName, "en"),
				h.credits !== undefined ? `${h.credits} ${h.creditSystem ?? "hp"}` : "",
				school ? (h.kind === "school-subject" ? "subject" : "course/level") : cycleLabel(h.cycle, "en"),
				h.kind === "course" && !h.syllabi?.length ? "no syllabus yet" : "",
			].filter(Boolean);
			return <li key={h.ref}>
				<button type="button" className={ROW} onClick={() => shell.go(school ? { page: "school", ref: h.ref } : { page: "course", ref: h.ref })}>
					<span className="text-[0.9375rem] font-medium">{pick(h.title, "en")} {kindLabel(h.kind) && <span className={CHIP}>{kindLabel(h.kind)}</span>}
						{h.discontinued && <span className={CHIP}>Discontinued</span>}</span>
					<span className={MUTED}>{meta.join(" · ")}</span>
				</button>
			</li>;
		})}
	</ul>;
}

function MyCourses({ shell }: { shell: Shell }) {
	const enrolments = shell.state?.progress.enrolments ?? [];
	return <div>
		{!enrolments.length
			? <p className="my-4 max-w-xl leading-normal text-muted-foreground">Search for a course you take and choose Add to my courses. Lessons follow its syllabus and track the learning outcomes you've demonstrated.</p>
			: <ul className="flex flex-col gap-0.5">
				{enrolments.map(e => <li key={e.ref}><MyCourseRow shell={shell} enrolment={e} /></li>)}
			</ul>}
	</div>;
}

function MyCourseRow({ shell, enrolment: e }: { shell: Shell; enrolment: CoursesState["progress"]["enrolments"][number] }) {
	const [view, setView] = useState<CourseView | null | undefined>(undefined);
	useEffect(() => {
		let live = true;
		api<CourseView>("course", { ref: e.ref, term: e.term }).then(v => live && setView(v), () => live && setView(null));
		return () => { live = false; };
	}, [e.ref, e.term]);
	const total = view?.syllabus?.learning_outcomes?.length ?? 0;
	const marks = view ? shell.state?.progress.outcomes[view.term ? `${view.ref}@${view.term}` : view.ref] ?? {} : {};
	const shown = Object.values(marks).filter(m => m.status === "demonstrated").length;
	return <button type="button" className={ROW} onClick={() => shell.go({ page: "course", ref: e.ref, term: e.term })}>
		<span className="text-[0.9375rem] font-medium">{e.title}</span>
		{view === null && <span className={MUTED}>{e.ref}</span>}
		{view && <span className={MUTED}>{[view.record.code, kindLabel(view.record.kind), view.record.discontinued && "Discontinued", pick(view.ownerName, "en"), view.term ? `syllabus ${termLabel(view.term, "en")}` : ""].filter(Boolean).join(" · ")}</span>}
		{view && total > 0 && <span className="mt-1 flex items-center gap-3">
			<ProgressBar done={shown} total={total} label="Outcomes demonstrated" />
			<span className={cn(MUTED, "whitespace-nowrap")}>{`${shown} of ${total} outcomes demonstrated`}</span>
		</span>}
	</button>;
}

// ── University course ───────────────────────────────────────────────────────────

function CoursePage({ shell, refId, term, back }: { shell: Shell; refId: string; term: string | null; back: () => void }) {
	const result = useLoad(() => api<CourseView>("course", { ref: refId, term }), [refId, term]);
	return <>
		<BackButton back={back} />
		<Loaded result={result}>{view => <CourseBody shell={shell} view={view} />}</Loaded>
	</>;
}

const courseTitle = (view: CourseView) => pick(view.record.title, "en") || view.syllabus?.title || view.record.code;
/** What the Study button on a course page starts a lesson about. */
function courseSubject(view: CourseView): Subject {
	return { ref: view.ref, term: view.term, code: view.record.code, title: courseTitle(view), school: false };
}

function CatalogueSection({ title, text }: { title: string; text?: CourseView["record"]["description"] }) {
	if (!pick(text, "en")) return null;
	return <section className="my-4">
		<h2 className={H2}>{title} {!text?.en?.trim() && text?.sv && <span className={CHIP}>Swedish original</span>}</h2>
		<Markdown text={pick(text, "en")} />
	</section>;
}

function ProgrammeCourses({ shell, view }: { shell: Shell; view: CourseView }) {
	const [choice, setChoice] = useState<Selection>({});
	const plan = curriculumView(view.curricula ?? [], "en", choice);
	return <section className="my-5">
		<h2 className={H2}>{plan.prose ? "Curriculum" : "Courses"}</h2>
		<div className="flex flex-wrap items-end gap-3 text-sm">
			{plan.tracks.size > 0 && <label className="flex min-w-0 flex-col gap-1">
				Track
				<select className={SELECT} value={plan.active}
					onChange={event => setChoice({ showDiscontinued: choice.showDiscontinued, track: event.target.value })}>
					{[...plan.tracks].map(([code, label]) => <option value={code} key={code}>{label}</option>)}
				</select>
			</label>}
			{plan.selected && <label className="flex min-w-0 flex-col gap-1">
				Plan revision
				<select className={SELECT} value={plan.selected.key}
					onChange={event => setChoice({ ...choice, revision: event.target.value })}>
					{plan.options.map(({ key, label }) => <option value={key} key={key}>{label}</option>)}
				</select>
			</label>}
			{plan.discontinued && <label className="flex min-h-9 items-center gap-2">
				<input type="checkbox" checked={!!choice.showDiscontinued}
					onChange={event => setChoice({ showDiscontinued: event.target.checked, track: plan.active, revision: plan.selected?.key })} />
				Show discontinued tracks
			</label>}
		</div>
		{plan.snapshot && <p className={MUTED}>As listed by UU on {plan.snapshot}</p>}
		{!plan.semesters.size && <p className={cn(MUTED, "my-3")}>Course list not available
			{plan.prose?.sv && !plan.prose.en && <> <span className={CHIP}>Swedish original</span></>}
		</p>}
		{plan.prose && <Markdown text={pick(plan.prose, "en")} />}
		{[...plan.semesters].map(([semester, groups]) => <section key={semester ?? "package"}>
			{semester && <h3 className="mt-6 mb-2 font-semibold">Semester {semester}</h3>}
			{groups.map((group, i) => {
				const label = groupLabel(group, "en");
				return <div key={i} className="my-3">
					{label && <h4 className="mb-1 text-sm font-medium">{label}</h4>}
					{group.requirement && <div className="mb-2">
						{!group.requirement.en && <span className={CHIP}>Swedish original</span>}
						<Markdown text={pick(group.requirement, "en")} />
					</div>}
					<ul className="divide-y border-y">
						{group.entries.map((entry, j) => {
							const row = memberRow(entry, "en");
							return <li key={j} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2.5">
								<div className="min-w-0 flex-1 basis-52">
									{row.ref
										? <button type="button" className="cursor-pointer text-left text-[0.9375rem] font-medium underline-offset-4 hover:underline focus-visible:underline"
											onClick={() => shell.go({ page: "course", ref: row.ref! })}>{row.title}</button>
										: <ExternalLink href={row.url}>{row.title} ↗</ExternalLink>}
									<p className={MUTED}>{[row.code, row.credits].filter(Boolean).join(" · ")}</p>
								</div>
								{row.status && <span className={CHIP}>{row.status}</span>}
							</li>;
						})}
					</ul>
				</div>;
			})}
		</section>)}
		{plan.url && !plan.snapshot && <ExternalLink href={plan.url}>Official curriculum at UU</ExternalLink>}
	</section>;
}

function PlannedTime({ shell, course, shown = 0, total = 0 }: { shell: Shell; course: string; shown?: number; total?: number }) {
	const budget = shell.state?.progress.budgets?.[course];
	const disclosure = useRef<HTMLDetailsElement>(null);
	const [busy, setBusy] = useState(false);
	if (!budget?.hours) return null;
	const save = async (hours: Hours | null) => {
		setBusy(true);
		const root = disclosure.current!;
		const title = root.parentElement?.querySelector("h1");
		if (await shell.update("budget", { ref: course, hours })) {
			root.open = false;
			if (hours) root.querySelector("summary")?.focus();
			else title?.focus();
		}
		setBusy(false);
	};
	const planned = formatHours(budget.hours);
	return <details ref={disclosure} className="my-1" onKeyDown={event => {
		if (event.key === "Escape" && event.currentTarget.open) {
			event.currentTarget.open = false;
			event.currentTarget.querySelector("summary")?.focus();
		}
	}}>
		<summary className={cn(MUTED, "flex w-fit cursor-pointer list-none flex-wrap items-baseline gap-x-2 rounded-sm focus-visible:ring-2 focus-visible:ring-ring")}>
			<span aria-live="polite">{`Planned: ${planned}${total ? ` · ${shown} of ${total} outcomes` : ""}`}</span>
			<span className={LINK}>Change<span className="sr-only"> planned time</span></span>
		</summary>
		<div role="group" aria-label="Planned time" className="my-2 flex flex-wrap gap-1.5">
			{budgetRanges(budget.estimate).map(hours => {
				const label = formatHours(hours);
				return <Button key={label} type="button" size="xs" variant={label === planned ? "default" : "outline"}
					aria-pressed={label === planned} disabled={busy} onClick={() => void save(hours)}>{label}</Button>;
			})}
			<Button type="button" size="xs" variant="ghost" disabled={busy} onClick={() => void save(null)}>Clear</Button>
		</div>
	</details>;
}

export function CourseBody({ shell, view }: { shell: Shell; view: CourseView }) {
	const s = view.syllabus;
	const title = courseTitle(view);
	const facts = [
		view.record.code,
		pick(view.ownerName, "en"),
		s?.credits ?? view.record.credits?.value ? `${s?.credits ?? view.record.credits?.value} ${view.record.credits?.system ?? "hp"}` : "",
		cycleLabel(s?.level?.cycle ?? view.record.cycle, "en"),
		s?.level?.main_fields?.map(f => `${f.field} ${f.progression ?? ""}`.trim()).join(", ") ?? "",
		s?.grading ? gradingLabel(s.grading) : "",
	].filter(Boolean);
	const subject = (focus?: Outcome): Subject => ({ ...courseSubject(view), ...(focus ? { focus } : {}) });
	const enrolled = shell.state?.progress.enrolments.find(e => e.ref === view.ref);
	const run = (operation: string, input: unknown) => void shell.update(operation, input);

	const uncertain = s ? uncertainFields(s) : [];
	const outcomes = s?.learning_outcomes ?? [];
	const marks = shell.state?.progress.outcomes[view.term ? `${view.ref}@${view.term}` : view.ref] ?? {};
	const next = nextOpenOutcome(outcomes, marks);
	const shownCount = outcomes.filter(o => marks[o.id]?.status === "demonstrated").length;
	const modules = s ? moduleLines(s.modules) : [];
	const structured = s?.prerequisites ? requirementsText(s.prerequisites.requirements) : [];

	const materials = shell.state?.materials?.[view.ref];
	const [removing, setRemoving] = useState(false);

	const kind = kindLabel(view.record.kind);
	const plan = view.plans.find(p => p.key === view.term);
	const current = view.plans.find(p => p.status === "Current");
	const url = pick(view.record.urls, "en");
	const original = (key: string) => view.fallback.includes(key) && <span className={CHIP}>Swedish original</span>;
	const header = <>
		<h1 tabIndex={-1} className="my-1 font-title text-2xl leading-tight tracking-tight">{title}</h1>
		{!kind && <PlannedTime shell={shell} course={view.ref} shown={shownCount} total={outcomes.length} />}
		<div className="mb-4 flex flex-wrap items-center gap-2">
			{kind && <span className={CHIP}>{kind}</span>}
			{view.record.discontinued && <span className={CHIP}>Discontinued</span>}
			<span className={MUTED}>{facts.join(" · ")}</span>
		</div>
	</>;
	const description = <CatalogueSection title="Description" text={view.record.description} />;
	const eligibility = <CatalogueSection title="Entry requirements" text={view.record.eligibility} />;
	if (kind) return <>
		{header}
		{url && <ExternalLink href={url}>Official {kind.toLowerCase()} page at {pick(view.ownerName, "en")}</ExternalLink>}
		<ProgrammeCourses shell={shell} view={view} />
		{description}
		{eligibility}
	</>;

	return <>
		{header}
		{!!view.partOf?.length && <PartOf shell={shell} parents={view.partOf} />}
		{plan && <div className="my-3 flex flex-wrap items-center gap-2">
			<select aria-label="Syllabus version" className={SELECT} value={view.term ?? ""}
				onChange={event => shell.go({ page: "course", ref: view.ref, term: event.target.value })}>
				{view.plans.map(p => <option key={p.key} value={p.key}>{planLabel(p.key, "en")} · {p.status}{!p.available && " (text unavailable)"}</option>)}
			</select>
			<span className={CHIP}>{plan.status}</span>
			{plan.status === "Upcoming" && <span className={MUTED}>From {planLabel(plan.key, "en")}</span>}
			{plan.status === "Older" && current && <div className="flex flex-wrap items-center gap-2 text-sm">
				A newer course plan applies from {planLabel(current.key, "en")}.
				{enrolled?.term === view.term && <Button variant="outline" size="sm" onClick={async () => {
					if (!await shell.update("enrol", { ref: view.ref, term: current.key })) return;
					shell.go({ page: "course", ref: view.ref, term: current.key });
				}}>Switch?</Button>}
			</div>}
		</div>}
		<div className="my-2 flex flex-wrap items-center gap-1.5">
			<Button onClick={() => shell.startLearning(subject(next), "teaching")}>{next ? "Start here" : "Study"}</Button>
			<Button variant="outline" onClick={() => shell.startLearning(subject(), "practice")}>Practise</Button>
			{enrolled && enrolled.term === view.term
				? <Button variant="ghost" onClick={() => materials ? setRemoving(true) : run("unenrol", { ref: view.ref })}>Remove from my courses</Button>
				: (enrolled || !view.record.discontinued) && <Button variant="outline" onClick={() => run("enrol", { ref: view.ref, term: view.term })}>
					{enrolled ? "Follow this version" : "Add to my courses"}
				</Button>}
		</div>
		<MaterialsCard summary={materials} open={() => openMaterials(view.ref, path => window.location.assign(path))} />
		{removing && materials && <HostDialog open tabs onClose={() => setRemoving(false)} aria-label="Remove from my courses"
			backdropProps={{ className: "fixed inset-0 z-50 flex items-center justify-center bg-background/80" }}
			frame={<div tabIndex={-1} className="mx-4 w-full max-w-md rounded-xl border bg-card p-5 shadow-lg outline-none" />}>
			<h3 className="mb-2 text-[1.0625rem] font-semibold">Remove {title} and its files?</h3>
			<p className="text-[0.9375rem] leading-normal text-muted-foreground">{`This also deletes your course materials (${materials.files} ${materials.files === 1 ? "file" : "files"}). You can't undo it. Your lessons stay.`}</p>
			<div className="mt-4 flex flex-wrap justify-end gap-1.5">
				<Button variant="ghost" onClick={() => setRemoving(false)}>Keep the course</Button>
				<Button variant="destructive" onClick={() => { setRemoving(false); run("unenrol", { ref: view.ref, files: true }); }}>Remove course and files</Button>
			</div>
		</HostDialog>}
		{description}
		{!s ? <>
			<p className={NOTICE}>The text of this course plan is unavailable.</p>
			{eligibility}
			{url && <ExternalLink href={url}>Course page</ExternalLink>}
		</> : <>
			{view.untranslated && !hasBody(s) && <p className={NOTICE}>The original text is unavailable. See the official syllabus.</p>}
			{uncertain.length > 0 && hasBody(s) && <p className={NOTICE}>{`Some fields were read with less certainty (${uncertain.join(", ")}). Check them against the official syllabus.`}</p>}

			{!outcomes.length && s.sections?.learning_outcomes && <section>
				<h2 className={H2}>Learning outcomes {original("learning_outcomes")}</h2>
				<p className={MUTED}>Original text. These outcomes are not tracked individually.</p>
				<Markdown text={s.sections.learning_outcomes} />
			</section>}
			{outcomes.length > 0 && <div>
				<h2 className={H2}>{`Learning outcomes · ${shownCount} of ${outcomes.length} demonstrated`} {original("learning_outcomes")}</h2>
				<ProgressBar done={shownCount} total={outcomes.length} label="Outcomes demonstrated" />
				<ul className="mt-3 flex flex-col gap-1">
					{outcomes.map(o => {
						const mark = marks[o.id];
						const state = mark?.status === "demonstrated" ? "shown" : mark?.status === "needs_work" ? "work" : "open";
						const label = state === "shown" ? "Demonstrated" : state === "work" ? "Needs work" : "";
						return <li key={o.id} className={cn("grid grid-cols-[3rem_1fr_auto] items-baseline gap-2 rounded-lg border-l-[3px] border-transparent px-2 py-1.5 hover:bg-accent max-sm:grid-cols-[2.5rem_1fr]",
							state === "shown" && "border-success", state === "work" && "border-warning")}>
							<span className="text-xs font-semibold tabular-nums text-muted-foreground">{o.id}</span>
							<span className="text-[0.9375rem] leading-snug">{o.text}{label && <span className={cn("ml-2 inline-block rounded-full px-1.5 align-[0.1em] text-[0.6875rem] font-semibold",
								state === "shown" ? "bg-success/15 text-success" : "bg-warning/15 text-warning")}>{label}</span>}</span>
							<span className="flex gap-1 whitespace-nowrap max-sm:col-start-2">
								<Button variant="link" size="xs" onClick={() => shell.startLearning(subject(o), "teaching")}>Study</Button>
								<OutcomeMenu id={o.id} shown={state === "shown"} onMark={() => run("mark", {
									ref: view.ref, term: view.term, id: o.id, status: state === "shown" ? null : "demonstrated",
								})} />
							</span>
						</li>;
					})}
				</ul>
			</div>}

			{modules.length > 0 && <Section title="Examination">{original("modules")}<Markdown text={modules.join("\n")} /></Section>}
			{!s.prerequisites?.text && eligibility}
			{s.prerequisites?.text && <Section title="Entry requirements">
				{original("entry_requirements")}
				{structured.length > 0 && <Markdown text={structured.join("\n")} />}
				<p className={MUTED}>{s.prerequisites.text}</p>
			</Section>}
			{([
				["content", "Content"],
				["assessment", "Examination details"],
				["instruction", "Teaching"],
				["other_directives", "Other directives"],
				["reading_list", "Reading list"],
				["transitional", "Transitional provisions"],
			] as const).map(([key, en]) => s.sections?.[key]
				? <Section key={key} title={en} open={key === "content"}>{original(key)}<Markdown text={s.sections[key]!} /></Section> : null)}
			<p className={cn(MUTED, "mt-6")}>
				<ExternalLink href={s.source.url}>Official syllabus</ExternalLink>
				{view.originalUrl && view.originalUrl !== s.source.url && <> · <ExternalLink href={view.originalUrl}>Swedish original</ExternalLink></>}
				{s.decision?.on ? ` · decided ${s.decision.on}` : ""}
			</p>
		</>}
	</>;
}

// ── School syllabus ─────────────────────────────────────────────────────────────

function SchoolPage({ shell, refId, back }: { shell: Shell; refId: string; back: () => void }) {
	const result = useLoad(() => api<SchoolView>("school", { ref: refId }), [refId]);
	return <>
		<BackButton back={back} />
		<Loaded result={result}>{view => <SchoolBody shell={shell} view={view} />}</Loaded>
	</>;
}

function SchoolBody({ shell, view }: { shell: Shell; view: SchoolView }) {
	const s = view.record;
	const title = pick(schoolTitle(s), "en");
	const facts = [
		s.code,
		"Skolverket",
		view.kind === "subject" ? "subject" : "course",
		s.points ? `${s.points} points` : "",
		s.school_types?.join(", ") ?? "",
		s.valid?.from ? `valid from ${s.valid.from}${s.valid.to ? ` to ${s.valid.to}` : ""}` : "",
	].filter(Boolean);
	const subject: Subject = { ref: view.ref, term: null, code: s.code, title, school: true };
	const criteria = s.grading_criteria?.length ? s.grading_criteria : view.parent?.grading_criteria ?? [];
	const from = s.grading_criteria?.length || !view.parent ? "" : ` (from the subject ${view.parent.code})`;
	const [country, owner] = view.ref.split("/");
	return <>
		<h1 tabIndex={-1} className="my-1 font-title text-2xl leading-tight tracking-tight">{title}</h1>
		<PlannedTime shell={shell} course={view.ref} />
		<p className={MUTED}>{facts.join(" · ")}</p>
		<div className="my-2 flex flex-wrap items-center gap-1.5">
			<Button onClick={() => shell.startLearning(subject, "teaching")}>Study</Button>
			<Button variant="outline" onClick={() => shell.startLearning(subject, "practice")}>Practise</Button>
		</div>
		{s.purpose && <Section title="Purpose" open={false}><Markdown text={s.purpose} /></Section>}
		{s.description && <Markdown text={s.description} />}
		{s.central_content?.length ? <Section title="Central content"><Markdown text={s.central_content.join("\n\n")} /></Section> : null}
		{criteria.length > 0 && <Section title={`Grading criteria${from}`}><Markdown text={criteria.map(c => c.text).join("\n\n")} /></Section>}
		{s.courses?.length ? <>
			<h2 className={H2}>Courses and levels</h2>
			<ul className="flex flex-col gap-0.5">
				{s.courses.map(c => <li key={c.code}>
					<button type="button" className={ROW} onClick={() => shell.go({ page: "school", ref: `${country}/${owner}/${c.code}` })}>
						<span className="text-[0.9375rem] font-medium">{c.name ?? c.code}</span>
						<span className={MUTED}>{[c.code, c.points ? `${c.points} points` : ""].filter(Boolean).join(" · ")}</span>
					</button>
				</li>)}
			</ul>
		</> : null}
		{s.source?.url && <p className={cn(MUTED, "mt-6")}><ExternalLink href={s.source.url}>Source: Skolverket</ExternalLink></p>}
	</>;
}

// ── Starting a lesson ───────────────────────────────────────────────────────────

/** The plugin's start dialog: the student can edit the opening message, then the
 * session opens and is linked to the syllabus. */
function StartDialog({ subject, kind, materials, onClose, onStarted }: {
	subject: Subject; kind: SessionKind; materials?: boolean; onClose: () => void; onStarted: (target: string) => void;
}) {
	const label = kind === "teaching" ? "lesson" : "practice session";
	const heading = `${kind === "teaching" ? "Study" : "Practise"} ${subject.title}`;
	const [message, setMessage] = useState(() => openingMessage(subject, kind));
	const [failure, setFailure] = useState("");
	const [busy, setBusy] = useState(false);
	const starter = useRef(new SessionStarter());
	const pending = useRef<AbortController | null>(null);
	useEffect(() => () => pending.current?.abort(), []);
	const cancel = () => {
		pending.current?.abort();
		onClose();
	};
	const textarea = useRef<HTMLTextAreaElement>(null);
	const start = async () => {
		setFailure("");
		const text = message.trim();
		if (!text) return setFailure("Write an opening message first.");
		setBusy(true);
		const controller = new AbortController();
		pending.current = controller;
		const { signal } = controller;
		try {
			const title = courseSessionTitle(subject);
			const target = await starter.current.start(kind === "practice" ? { title, kind: "practice" } : { title }, fetch, undefined, [], signal, text);
			const sessionId = target.slice("/chat/".length);
			await api("linkSession", { sessionId, ref: subject.ref, term: subject.term, title: subject.title }, signal).catch(() => {});
			if (signal.aborted) {
				clearOpeningPrompt(sessionId);
				return;
			}
			onStarted(target);
		} catch (error) {
			if (signal.aborted) return;
			setFailure(sessionStartError(error, errorText(error)));
			setBusy(false);
		}
	};
	return <HostDialog open onClose={cancel} aria-label={heading} initialFocusRef={textarea}
		backdropProps={{ className: "fixed inset-0 z-50 flex items-center justify-center bg-background/80 backdrop-blur-sm" }}
		frame={<div tabIndex={-1} className="relative mx-4 flex max-h-[85vh] w-full max-w-lg flex-col overflow-hidden rounded-xl border bg-card shadow-lg outline-none" />}>
		<div className="flex min-h-0 flex-col gap-2 overflow-y-auto p-5">
			<h3 className="m-0 pr-8 text-[1.0625rem] font-semibold">{heading}</h3>
			<p className={MUTED}>{materials ? "The tutor works from the syllabus and your course materials." : "The tutor works from the syllabus."}</p>
			<Textarea ref={textarea} aria-label="Opening message" rows={6} value={message} onChange={event => setMessage(event.target.value)} className="min-h-32 resize-y" />
			{failure && <p role="alert" className="text-[0.8125rem] text-destructive">{failure}</p>}
			<div className="mt-1 flex justify-end gap-1.5">
				<Button variant="ghost" onClick={cancel}>Cancel</Button>
				<Button disabled={busy} onClick={() => void start()}>{`Start ${label}`}</Button>
			</div>
		</div>
		<button type="button" aria-label="Close dialog" title="Close" onClick={cancel}
			className="absolute right-2 top-2 z-10 size-7 rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground">
			<svg viewBox="0 0 16 16" className="mx-auto size-3.5" fill="none" stroke="currentColor" strokeWidth="1.5"><path d="M4 4l8 8M12 4l-8 8" /></svg>
		</button>
	</HostDialog>;
}

// ── The tutorial's hand-over ──────────────────────────────────────────────────

type Enrolment = CoursesState["progress"]["enrolments"][number];

/** The course most recently added: the one the tour's first lesson is about. */
export function latestEnrolment(state: CoursesState | null): Enrolment | null {
	const list = state?.progress.enrolments.filter(e => !e.readOnly) ?? [];
	return list.reduce<Enrolment | null>((latest, e) => (!latest || e.addedAt > latest.addedAt ? e : latest), null);
}

export async function readCoursesState(signal?: AbortSignal): Promise<CoursesState> {
	return api<CoursesState>("state", undefined, signal);
}

/** The Study button's own start dialog for an added course (the tutorial's last
 *  step): the course page is read the same way, so the opening message, the
 *  syllabus version and the session link are exactly the Study button's. */
export function StudyCourseDialog({ enrolment, onClose, onStarted }: { enrolment: Enrolment; onClose: () => void; onStarted: (target: string) => void }) {
	const [view, setView] = useState<CourseView | null | undefined>(undefined);
	useEffect(() => {
		const controller = new AbortController();
		api<CourseView>("course", { ref: enrolment.ref, term: enrolment.term }, controller.signal).then(setView, () => { if (!controller.signal.aborted) setView(null); });
		return () => controller.abort();
	}, [enrolment.ref, enrolment.term]);
	if (view === undefined || (view && view.record.kind !== "course")) return null;
	// Without the course data, the enrolment still names the course and its syllabus version.
	const subject: Subject = view ? courseSubject(view)
		: { ref: enrolment.ref, term: enrolment.term, code: parseRef(enrolment.ref)?.code ?? enrolment.ref, title: enrolment.title, school: false };
	return <StartDialog subject={subject} kind="teaching" onClose={onClose} onStarted={onStarted} />;
}

/** The programmes and packages that include a course: the first few, the rest behind a toggle so a
 *  course in many programmes doesn't push its own content down. */
const PART_OF_SHOWN = 3;
export function PartOf({ shell, parents }: { shell: Shell; parents: readonly ParentProgramme[] }) {
	const [open, setOpen] = useState(false);
	const shown = open ? parents : parents.slice(0, PART_OF_SHOWN);
	const hidden = parents.length - shown.length;
	return <p className={MUTED}>Part of {shown.map(({ ref, title }, i) =>
		<span key={ref}>{i > 0 && ", "}<button className={LINK} onClick={() => shell.go({ page: "course", ref })}>{pick(title, "en")}</button></span>)}
		{hidden > 0 && <> <button className={LINK} aria-expanded={false} onClick={() => setOpen(true)}>+{hidden} more</button></>}
		{open && parents.length > PART_OF_SHOWN && <> <button className={LINK} aria-expanded onClick={() => setOpen(false)}>Show fewer</button></>}
	</p>;
}

