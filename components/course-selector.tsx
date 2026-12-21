"use client";

/**
 * Hosted Course selector: the native port of the Course selector plugin's view
 * (plugins/course-selector/src/{main,pages,shell}.ts), which cannot run in hosted
 * mode. Search courses and school syllabi, keep "My courses" with outcome progress,
 * read a syllabus, and start a lesson or practice session on it. Same copy and
 * behaviour as the plugin, built from the app's own components. Where the student
 * is (search text, the page shown) stays in memory, never in the URL or browser
 * storage: course choices are private.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { HostDialog } from "@/components/host-dialog";
import { HostMarkdown } from "@/components/host-markdown";
import { useServerEvent, useServerResync } from "@/components/server-events";
import { SessionStarter } from "@/components/start-session";
import { TopBar } from "@/components/top-bar";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import {
	cycleLabel,
	gradingLabel,
	hasBody,
	languageName,
	moduleLines,
	parseRef,
	pick,
	requirementsText,
	schoolTitle,
	tag,
	termLabel,
	uncertainFields,
	type Outcome,
} from "@/plugins/course-selector/src/atlas.ts";
import type { CourseView, Hit, SchoolView } from "@/plugins/course-selector/src/protocol.ts";
import type { CoursesLang as Lang, CoursesState } from "@/lib/hosted-courses.ts";

type Route = { page: "home" } | { page: "course"; ref: string; term?: string | null } | { page: "school"; ref: string };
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
}

const FIELD_SV: Record<string, string> = {
	"valid from": "giltighet",
	credits: "omfattning",
	level: "nivå",
	grading: "betygsskala",
	decision: "beslut",
	"learning outcomes": "lärandemål",
	modules: "examinationsdelar",
	prerequisites: "behörighet",
};

async function api<T>(operation: string, input?: unknown, signal?: AbortSignal): Promise<T> {
	const res = await fetch(`/api/hosted/courses/${operation}`, input === undefined
		? { cache: "no-store", signal }
		: { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input), signal });
	const body = await res.json().catch(() => null) as { error?: unknown } | null;
	if (!res.ok) throw new Error(typeof body?.error === "string" ? body.error : "Something went wrong. Try again.");
	return body as T;
}
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function openingMessage(s: Subject, kind: SessionKind, lang: string): string {
	const reference = tag(s.term ? `${s.ref}@${s.term}` : s.ref);
	const version = s.term ? (lang === "sv" ? ` som gäller från ${termLabel(s.term, "sv")}` : ` valid from ${termLabel(s.term, "en")}`) : "";
	const sv = lang === "sv";
	let message: string;
	if (s.school)
		message =
			kind === "teaching"
				? sv
					? `Jag läser ${s.title} (${s.code}). Hjälp mig lära mig det centrala innehållet och nå betygskriterierna. ${reference}`
					: `I'm studying ${s.title} (${s.code}). Help me learn its central content and reach its grading criteria. ${reference}`
				: sv
					? `Ge mig övningsuppgifter i ${s.title} (${s.code}) på olika betygsnivåer (E, C och A). ${reference}`
					: `Give me practice problems in ${s.title} (${s.code}) at different grade levels (E, C and A). ${reference}`;
	else
		message =
			kind === "teaching"
				? sv
					? `Jag läser ${s.title} (${s.code}). Hjälp mig lära mig kursen enligt kursplanen${version}. ${reference}`
					: `I'm studying ${s.title} (${s.code}). Help me learn it according to the syllabus${version}. ${reference}`
				: sv
					? `Ge mig övningsuppgifter i ${s.title} (${s.code}) utifrån kursplanens lärandemål${version}. ${reference}`
					: `Give me practice problems in ${s.title} (${s.code}) based on the syllabus's learning outcomes${version}. ${reference}`;
	if (s.focus)
		message += sv ? `\nFokusera på lärandemål ${s.focus.id}: ${s.focus.text}` : `\nFocus on learning outcome ${s.focus.id}: ${s.focus.text}`;
	return message;
}

// ── Shared state ────────────────────────────────────────────────────────────────

interface Shell {
	state: CoursesState | null;
	lang: Lang;
	t: (sv: string, en: string) => string;
	/** Run a backend operation that answers with the new state. */
	update: (operation: string, input?: unknown) => Promise<void>;
	go: (route: Route) => void;
	startLearning: (subject: Subject, kind: SessionKind) => void;
}

const SELECT = "h-9 max-w-full rounded-md border border-input bg-transparent px-3 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 dark:bg-input/30";
const H2 = "mt-6 mb-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground";
const MUTED = "text-[0.8125rem] leading-snug text-muted-foreground";
const NOTICE = "my-3 rounded-lg border border-warning/45 px-3 py-2 text-[0.8125rem] leading-snug";
const ROW = "flex w-full flex-col gap-0.5 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring";
const LINK = "text-[0.8125rem] text-primary underline-offset-4 hover:underline";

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
			if (request !== sequence.current) return;
			setState(next);
			setStateError(null);
		} catch (error) {
			if (request === sequence.current) setStateError(errorText(error));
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

	// English only (owner, 2026-12-21). Syllabi with no English translation still show their Swedish
	// original, with a note saying so.
	const lang = "en" as Lang;
	const t = useCallback((sv: string, en: string) => (lang === "sv" ? sv : en), [lang]);

	const [route, setRoute] = useState<Route>({ page: "home" });
	const history = useRef<Route[]>([]);
	const scroller = useRef<HTMLDivElement>(null);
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
	const back = history.current.length ? () => {
		const previous = history.current.pop();
		if (previous) setRoute(previous);
	} : null;

	const [starting, setStarting] = useState<{ subject: Subject; kind: SessionKind } | null>(null);
	const startLearning = useCallback((subject: Subject, kind: SessionKind) => setStarting({ subject, kind }), []);
	const shell: Shell = { state, lang, t, update, go, startLearning };
	const [ui, setUi] = useState({ query: "", scope: "all" as Scope, owner: "" });

	return <div data-page-frame="" className="flex h-dvh min-w-0">
		<div className="flex min-w-0 flex-1 flex-col">
			<TopBar>
				<h1 className="min-w-0 truncate font-title text-3xl tracking-tight">Course selector</h1>
				<div className="min-w-4 flex-1" aria-hidden="true" />
			</TopBar>
			<div ref={scroller} className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto">
				<div className="mx-auto box-border w-full max-w-[54rem] px-6 pt-4 pb-12 max-sm:px-4">
					{stateError && <p role="alert" className="text-[0.8125rem] text-destructive">{stateError}</p>}
					{route.page === "home" && <Home shell={shell} ui={ui} setUi={setUi} />}
					{route.page === "course" && <CoursePage key={route.ref} shell={shell} refId={route.ref} term={route.term ?? null} back={back ?? (() => go({ page: "home" }))} />}
					{route.page === "school" && <SchoolPage key={route.ref} shell={shell} refId={route.ref} back={back ?? (() => go({ page: "home" }))} />}
				</div>
			</div>
		</div>
		{starting && <StartDialog shell={shell} subject={starting.subject} kind={starting.kind} onClose={() => setStarting(null)}
			onStarted={target => { setStarting(null); router.push(target); }} />}
	</div>;
}

// ── Pieces ──────────────────────────────────────────────────────────────────────

function BackButton({ shell, back }: { shell: Shell; back: () => void }) {
	return <button type="button" onClick={back} className="mb-2 text-[0.8125rem] text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring">
		← {shell.t("Tillbaka", "Back")}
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

function Loaded<T>({ shell, result, children }: { shell: Shell; result: ReturnType<typeof useLoad<T>>; children: (value: T) => ReactNode }) {
	if (result.error) return <>
		<p className="my-2 text-[0.8125rem] text-destructive">{result.error}</p>
		<Button variant="outline" size="sm" onClick={result.retry}>{shell.t("Försök igen", "Try again")}</Button>
	</>;
	if (result.data === undefined) return <p className={cn(MUTED, "py-4")}>{shell.t("Laddar…", "Loading…")}</p>;
	return <>{children(result.data)}</>;
}

// ── Home ────────────────────────────────────────────────────────────────────────

function Home({ shell, ui, setUi }: { shell: Shell; ui: { query: string; scope: Scope; owner: string }; setUi: (ui: { query: string; scope: Scope; owner: string }) => void }) {
	const { state: s, t, lang } = shell;
	const [hits, setHits] = useState<{ hits?: Hit[]; error?: string } | null>(null);
	const [query, setQuery] = useState(ui.query);
	const seq = useRef(0);
	useEffect(() => {
		const text = query.trim();
		const run = () => {
			setUi({ ...ui, query });
			if (!text) return setHits(null);
			const mine = ++seq.current;
			api<Hit[]>("search", { query: text, scope: ui.scope, owner: ui.owner || undefined }).then(
				found => mine === seq.current && setHits({ hits: found }),
				error => mine === seq.current && setHits({ error: errorText(error) }),
			);
		};
		const timer = setTimeout(run, text === ui.query.trim() ? 0 : 200);
		return () => clearTimeout(timer);
	}, [query, ui.scope, ui.owner]);
	const owners = useMemo(() => (s?.owners ?? []).filter(o => !o.national)
		.sort((a, b) => pick(a.name, lang).localeCompare(pick(b.name, lang), "sv")), [s, lang]);

	return <>
		<div className="mt-1 mb-3">
			{!s ? <p className={MUTED}>{t("Laddar…", "Loading…")}</p> : <>
				{s.source && <p className={MUTED}>{t(
					`Officiella kursplaner från ${s.source.label}: ${s.source.counts.courses} kurser vid ${s.source.counts.institutions} ${s.source.counts.institutions === 1 ? "lärosäte" : "lärosäten"}, ${s.source.counts.school} skolkursplaner.`,
					`Official syllabi from ${s.source.label}: ${s.source.counts.courses} courses at ${s.source.counts.institutions} ${s.source.counts.institutions === 1 ? "institution" : "institutions"}, ${s.source.counts.school} school syllabi.`,
				)}</p>}
				{s.loading && <p className={MUTED}>{t("Hämtar data…", "Loading data…")}</p>}
				{s.error && <p className={NOTICE}>{s.error}</p>}
			</>}
		</div>
		<div className="my-3 flex flex-wrap gap-2">
			<input type="search" aria-label="Search" value={query} onChange={event => setQuery(event.target.value)}
				placeholder={t("Sök kurskod eller namn, t.ex. 1MA013 eller envariabelanalys", "Search a code or name, e.g. 1MA013 or calculus")}
				className={cn(SELECT, "min-w-0 flex-[1_1_18rem] placeholder:text-muted-foreground")} />
			<select aria-label="Scope" className={SELECT} value={ui.scope} onChange={event => setUi({ ...ui, query, scope: event.target.value as Scope })}>
				<option value="all">{t("Allt", "Everything")}</option>
				<option value="university">{t("Högskolekurser", "University courses")}</option>
				<option value="school">{t("Skolkursplaner", "School syllabi")}</option>
			</select>
			<select aria-label="Institution" className={SELECT} value={ui.owner} onChange={event => setUi({ ...ui, query, owner: event.target.value })}>
				<option value="">{t("Alla lärosäten", "All institutions")}</option>
				{owners.map(o => <option key={o.id} value={o.id}>{pick(o.name, lang)}</option>)}
			</select>
		</div>
		{query.trim()
			? hits?.error ? <p className="my-2 text-[0.8125rem] text-destructive">{hits.error}</p>
				: hits?.hits && <HitList shell={shell} hits={hits.hits} />
			: <MyCourses shell={shell} />}
		<p className={cn(MUTED, "mt-8")}>{t(
			"Kursdata: course-atlas, CC BY-SA 4.0; källa: UU:s kursplaner.",
			"Course data: course-atlas, CC BY-SA 4.0; source: UU syllabi.",
		)}</p>
	</>;
}

function HitList({ shell, hits }: { shell: Shell; hits: Hit[] }) {
	const { t, lang } = shell;
	if (!hits.length) return <p className="my-4 max-w-xl leading-normal text-muted-foreground">{t("Inga träffar.", "No matches.")}</p>;
	return <ul className="flex flex-col gap-0.5">
		{hits.map(h => {
			const school = h.kind.startsWith("school-");
			const meta = [
				h.code,
				pick(h.ownerName, lang),
				h.credits !== undefined ? `${h.credits} ${h.creditSystem ?? "hp"}` : "",
				school ? (h.kind === "school-subject" ? t("ämne", "subject") : t("kurs/nivå", "course/level")) : cycleLabel(h.cycle, lang),
				!school && !h.syllabi?.length ? t("ingen kursplan ännu", "no syllabus yet") : "",
			].filter(Boolean);
			return <li key={h.ref}>
				<button type="button" className={ROW} onClick={() => shell.go(school ? { page: "school", ref: h.ref } : { page: "course", ref: h.ref })}>
					<span className="text-[0.9375rem] font-medium">{pick(h.title, lang)}</span>
					<span className={MUTED}>{meta.join(" · ")}</span>
				</button>
			</li>;
		})}
	</ul>;
}

function MyCourses({ shell }: { shell: Shell }) {
	const { t } = shell;
	const enrolments = shell.state?.progress.enrolments ?? [];
	return <div>
		<h2 className={H2}>{t("Mina kurser", "My courses")}</h2>
		{!enrolments.length
			? <p className="my-4 max-w-xl leading-normal text-muted-foreground">{t(
				"Sök efter en kurs du läser och välj Lägg till i mina kurser. Lektionerna utgår då från kursplanen och du ser vilka lärandemål du har visat.",
				"Search for a course you take and choose Add to my courses. Lessons then work from its syllabus, and you see which learning outcomes you have shown.",
			)}</p>
			: <ul className="flex flex-col gap-0.5">
				{enrolments.map(e => <li key={e.ref}><MyCourseRow shell={shell} enrolment={e} /></li>)}
			</ul>}
	</div>;
}

function MyCourseRow({ shell, enrolment: e }: { shell: Shell; enrolment: CoursesState["progress"]["enrolments"][number] }) {
	const { t, lang } = shell;
	const [view, setView] = useState<CourseView | null | undefined>(undefined);
	useEffect(() => {
		let live = true;
		api<CourseView>("course", { ref: e.ref, term: e.term }).then(v => live && setView(v), () => live && setView(null));
		return () => { live = false; };
	}, [e.ref, e.term, lang]);
	const total = view?.syllabus?.learning_outcomes?.length ?? 0;
	const marks = view ? shell.state?.progress.outcomes[view.term ? `${view.ref}@${view.term}` : view.ref] ?? {} : {};
	const shown = Object.values(marks).filter(m => m.status === "demonstrated").length;
	return <button type="button" className={ROW} onClick={() => shell.go({ page: "course", ref: e.ref, term: e.term })}>
		<span className="text-[0.9375rem] font-medium">{e.title}</span>
		{view === null && <span className={MUTED}>{e.ref}</span>}
		{view && <span className={MUTED}>{[view.record.code, pick(view.ownerName, lang), view.term ? `${t("kursplan", "syllabus")} ${termLabel(view.term, lang)}` : ""].filter(Boolean).join(" · ")}</span>}
		{view && total > 0 && <span className="mt-1 flex items-center gap-3">
			<ProgressBar done={shown} total={total} label={t("Visade lärandemål", "Outcomes shown")} />
			<span className={cn(MUTED, "whitespace-nowrap")}>{t(`${shown} av ${total} lärandemål visade`, `${shown} of ${total} outcomes shown`)}</span>
		</span>}
	</button>;
}

// ── University course ───────────────────────────────────────────────────────────

function CoursePage({ shell, refId, term, back }: { shell: Shell; refId: string; term: string | null; back: () => void }) {
	const result = useLoad(() => api<CourseView>("course", { ref: refId, term }), [refId, term, shell.lang]);
	return <>
		<BackButton shell={shell} back={back} />
		<Loaded shell={shell} result={result}>{view => <CourseBody shell={shell} view={view} />}</Loaded>
	</>;
}

const courseTitle = (view: CourseView, lang: Lang) => pick(view.record.title, lang) || view.syllabus?.title || view.record.code;
/** What the Study button on a course page starts a lesson about. */
function courseSubject(view: CourseView, lang: Lang): Subject {
	return { ref: view.ref, term: view.term, code: view.record.code, title: courseTitle(view, lang), school: false };
}

function CourseBody({ shell, view }: { shell: Shell; view: CourseView }) {
	const { t, lang } = shell;
	const s = view.syllabus;
	const title = courseTitle(view, lang);
	const facts = [
		view.record.code,
		pick(view.ownerName, lang),
		s?.credits ?? view.record.credits?.value ? `${s?.credits ?? view.record.credits?.value} ${view.record.credits?.system ?? "hp"}` : "",
		cycleLabel(s?.level?.cycle ?? view.record.cycle, lang),
		s?.level?.main_fields?.map(f => `${f.field} ${f.progression ?? ""}`.trim()).join(", ") ?? "",
		s?.grading ? gradingLabel(s.grading) : "",
	].filter(Boolean);
	const subject = (focus?: Outcome): Subject => ({ ...courseSubject(view, lang), ...(focus ? { focus } : {}) });
	const enrolled = shell.state?.progress.enrolments.find(e => e.ref === view.ref);
	const run = (operation: string, input: unknown) => void shell.update(operation, input);

	const uncertain = s ? uncertainFields(s).map(f => (lang === "sv" ? (FIELD_SV[f] ?? f) : f)) : [];
	const outcomes = s?.learning_outcomes ?? [];
	const marks = shell.state?.progress.outcomes[view.term ? `${view.ref}@${view.term}` : view.ref] ?? {};
	const shownCount = outcomes.filter(o => marks[o.id]?.status === "demonstrated").length;
	const modules = s ? moduleLines(s.modules) : [];
	const structured = s?.prerequisites ? requirementsText(s.prerequisites.requirements) : [];

	return <>
		<h1 className="my-1 font-title text-2xl leading-tight tracking-tight">{title}</h1>
		<p className={MUTED}>{facts.join(" · ")}</p>
		<div className="my-2 flex flex-wrap items-center gap-1.5">
			{view.terms.length > 0 && <select aria-label={t("Kursplanens version", "Syllabus version")} className={SELECT} value={view.term ?? ""}
				onChange={event => shell.go({ page: "course", ref: view.ref, term: event.target.value })}>
				{view.terms.map(term => <option key={term} value={term}>{`${t("Kursplan från", "Syllabus from")} ${termLabel(term, lang)}`}</option>)}
			</select>}
			<Button onClick={() => shell.startLearning(subject(), "teaching")}>{t("Studera", "Study")}</Button>
			<Button variant="outline" onClick={() => shell.startLearning(subject(), "practice")}>{t("Öva", "Practise")}</Button>
			{enrolled && enrolled.term === view.term
				? <Button variant="ghost" onClick={() => run("unenrol", { ref: view.ref })}>{t("Ta bort från mina kurser", "Remove from my courses")}</Button>
				: <Button variant="outline" onClick={() => run("enrol", { ref: view.ref, term: view.term })}>
					{enrolled ? t("Följ den här versionen", "Follow this version") : t("Lägg till i mina kurser", "Add to my courses")}
				</Button>}
		</div>

		{!s ? <>
			<p className={NOTICE}>{t("Ingen kursplan finns i kursdatan för den här kursen ännu.", "The course data has no syllabus for this course yet.")}</p>
			{pick(view.record.description, lang) && <Markdown text={pick(view.record.description, lang)} />}
			{pick(view.record.eligibility, lang) && <>
				<h2 className={H2}>{t("Behörighet", "Entry requirements")}</h2>
				<Markdown text={pick(view.record.eligibility, lang)} />
			</>}
			{pick(view.record.urls, lang) && <ExternalLink href={pick(view.record.urls, lang)}>{t("Kurssidan", "Course page")}</ExternalLink>}
		</> : <>
			{view.untranslated && <p className={NOTICE}>{hasBody(s)
				? t(`${pick(view.ownerName, lang)} har inte översatt den här kursplanen till svenska. Det här är originalet på ${s.lang === "en" ? "engelska" : s.lang}.`,
					`${pick(view.ownerName, lang)} has not translated this syllabus into English. This is the ${languageName(s.lang)} original.`)
				: t("Den här versionen är inte översatt, och originalet finns inte i kursdatan ännu. Se den officiella kursplanen.",
					"This version has not been translated, and the course data does not have the original yet. See the official syllabus.")}</p>}
			{uncertain.length > 0 && hasBody(s) && <p className={NOTICE}>{t(
				`Några uppgifter är osäkert tolkade (${uncertain.join(", ")}). Kontrollera mot den officiella kursplanen.`,
				`Some fields were read with less certainty (${uncertain.join(", ")}). Check them against the official syllabus.`,
			)}</p>}

			{outcomes.length > 0 && <div>
				<h2 className={H2}>{t(`Lärandemål · ${shownCount} av ${outcomes.length} visade`, `Learning outcomes · ${shownCount} of ${outcomes.length} shown`)}</h2>
				<ProgressBar done={shownCount} total={outcomes.length} label={t("Visade lärandemål", "Outcomes shown")} />
				<ul className="mt-3 flex flex-col gap-1">
					{outcomes.map(o => {
						const mark = marks[o.id];
						const state = mark?.status === "demonstrated" ? "shown" : mark?.status === "needs_work" ? "work" : "open";
						const label = state === "shown" ? t("Visat", "Shown") : state === "work" ? t("Behöver övas", "Needs work") : "";
						return <li key={o.id} className={cn("grid grid-cols-[3rem_1fr_auto] items-baseline gap-2 rounded-lg border-l-[3px] border-transparent px-2 py-1.5 hover:bg-accent max-sm:grid-cols-[2.5rem_1fr]",
							state === "shown" && "border-success", state === "work" && "border-warning")}>
							<span className="text-xs font-semibold tabular-nums text-muted-foreground">{o.id}</span>
							<span className="text-[0.9375rem] leading-snug">{o.text}{label && <span className={cn("ml-2 inline-block rounded-full px-1.5 align-[0.1em] text-[0.6875rem] font-semibold",
								state === "shown" ? "bg-success/15 text-success" : "bg-warning/15 text-warning")}>{label}</span>}</span>
							<span className="flex gap-1 whitespace-nowrap max-sm:col-start-2">
								<Button variant="link" size="xs" onClick={() => shell.startLearning(subject(o), "teaching")}>{t("Studera", "Study")}</Button>
								<Button variant="link" size="xs" onClick={() => run("mark", { ref: view.ref, term: view.term, id: o.id, status: state === "shown" ? null : "demonstrated" })}>
									{state === "shown" ? t("Ångra", "Undo") : t("Jag kan det", "I know this")}
								</Button>
							</span>
						</li>;
					})}
				</ul>
			</div>}

			{modules.length > 0 && <Section title={t("Examination", "Examination")}><Markdown text={modules.join("\n")} /></Section>}
			{s.prerequisites?.text && <Section title={t("Behörighet", "Entry requirements")}>
				{structured.length > 0 && <Markdown text={structured.join("\n")} />}
				<p className={MUTED}>{s.prerequisites.text}</p>
			</Section>}
			{([
				["content", "Innehåll", "Content"],
				["assessment", "Examinationsformer", "Examination details"],
				["instruction", "Undervisning", "Teaching"],
				["other_directives", "Övriga föreskrifter", "Other directives"],
			] as const).map(([key, sv, en]) => s.sections?.[key]
				? <Section key={key} title={t(sv, en)} open={key === "content"}><Markdown text={s.sections[key]!} /></Section> : null)}
			<p className={cn(MUTED, "mt-6")}>
				<ExternalLink href={s.source.url}>{t("Officiell kursplan", "Official syllabus")}</ExternalLink>
				{s.decision?.on ? ` · ${t("fastställd", "decided")} ${s.decision.on}` : ""}
			</p>
		</>}
	</>;
}

// ── School syllabus ─────────────────────────────────────────────────────────────

function SchoolPage({ shell, refId, back }: { shell: Shell; refId: string; back: () => void }) {
	const result = useLoad(() => api<SchoolView>("school", { ref: refId }), [refId]);
	return <>
		<BackButton shell={shell} back={back} />
		<Loaded shell={shell} result={result}>{view => <SchoolBody shell={shell} view={view} />}</Loaded>
	</>;
}

function SchoolBody({ shell, view }: { shell: Shell; view: SchoolView }) {
	const { t } = shell;
	const s = view.record;
	const title = pick(schoolTitle(s), "sv");
	const facts = [
		s.code,
		"Skolverket",
		view.kind === "subject" ? t("ämne", "subject") : t("kurs", "course"),
		s.points ? `${s.points} poäng` : "",
		s.school_types?.join(", ") ?? "",
		s.valid?.from ? `${t("gäller från", "valid from")} ${s.valid.from}${s.valid.to ? ` ${t("till", "to")} ${s.valid.to}` : ""}` : "",
	].filter(Boolean);
	const subject: Subject = { ref: view.ref, term: null, code: s.code, title, school: true };
	const criteria = s.grading_criteria?.length ? s.grading_criteria : view.parent?.grading_criteria ?? [];
	const from = s.grading_criteria?.length || !view.parent ? "" : ` (${t("från ämnet", "from the subject")} ${view.parent.code})`;
	const [country, owner] = view.ref.split("/");
	return <>
		<h1 className="my-1 font-title text-2xl leading-tight tracking-tight">{title}</h1>
		<p className={MUTED}>{facts.join(" · ")}</p>
		<div className="my-2 flex flex-wrap items-center gap-1.5">
			<Button onClick={() => shell.startLearning(subject, "teaching")}>{t("Studera", "Study")}</Button>
			<Button variant="outline" onClick={() => shell.startLearning(subject, "practice")}>{t("Öva", "Practise")}</Button>
		</div>
		{s.purpose && <Section title={t("Ämnets syfte", "Purpose")} open={false}><Markdown text={s.purpose} /></Section>}
		{s.description && <Markdown text={s.description} />}
		{s.central_content?.length ? <Section title={t("Centralt innehåll", "Central content")}><Markdown text={s.central_content.join("\n\n")} /></Section> : null}
		{criteria.length > 0 && <Section title={`${t("Betygskriterier", "Grading criteria")}${from}`}><Markdown text={criteria.map(c => c.text).join("\n\n")} /></Section>}
		{s.courses?.length ? <>
			<h2 className={H2}>{t("Kurser och nivåer", "Courses and levels")}</h2>
			<ul className="flex flex-col gap-0.5">
				{s.courses.map(c => <li key={c.code}>
					<button type="button" className={ROW} onClick={() => shell.go({ page: "school", ref: `${country}/${owner}/${c.code}` })}>
						<span className="text-[0.9375rem] font-medium">{c.name ?? c.code}</span>
						<span className={MUTED}>{[c.code, c.points ? `${c.points} poäng` : ""].filter(Boolean).join(" · ")}</span>
					</button>
				</li>)}
			</ul>
		</> : null}
		{s.source?.url && <p className={cn(MUTED, "mt-6")}><ExternalLink href={s.source.url}>{t("Källa: Skolverket", "Source: Skolverket")}</ExternalLink></p>}
	</>;
}

// ── Starting a lesson ───────────────────────────────────────────────────────────

/** The plugin's start dialog: the student can edit the opening message, then the
 * session opens and is linked to the syllabus. */
function StartDialog({ shell, subject, kind, onClose, onStarted }: {
	shell: Pick<Shell, "t" | "lang">; subject: Subject; kind: SessionKind; onClose: () => void; onStarted: (target: string) => void;
}) {
	const { t } = shell;
	const sv = shell.lang === "sv";
	const label = kind === "teaching" ? (sv ? "lektion" : "lesson") : sv ? "övningspass" : "practice session";
	const heading = kind === "teaching" ? `${t("Studera", "Study")} ${subject.title}` : `${t("Öva", "Practise")} ${subject.title}`;
	const [message, setMessage] = useState(() => openingMessage(subject, kind, shell.lang));
	const [failure, setFailure] = useState("");
	const [busy, setBusy] = useState(false);
	const starter = useRef(new SessionStarter());
	const textarea = useRef<HTMLTextAreaElement>(null);
	const start = async () => {
		setFailure("");
		const text = message.trim();
		if (!text) return setFailure(t("Skriv ett första meddelande.", "Write an opening message first."));
		setBusy(true);
		try {
			const target = await starter.current.start(kind === "practice" ? { title: text, kind: "practice" } : { title: text }, fetch);
			const sessionId = target.slice("/chat/".length);
			await api("linkSession", { sessionId, ref: subject.ref, term: subject.term, title: subject.title }).catch(() => {});
			onStarted(target);
		} catch (error) {
			setFailure(errorText(error));
			setBusy(false);
		}
	};
	return <HostDialog open onClose={onClose} aria-label={heading} initialFocusRef={textarea}
		backdropProps={{ className: "fixed inset-0 z-50 flex items-center justify-center bg-background/80 backdrop-blur-sm" }}
		frame={<div tabIndex={-1} className="relative mx-4 flex max-h-[85vh] w-full max-w-lg flex-col overflow-hidden rounded-xl border bg-card shadow-lg outline-none" />}>
		<div className="flex min-h-0 flex-col gap-2 overflow-y-auto p-5">
			<h3 className="m-0 pr-8 text-[1.0625rem] font-semibold">{heading}</h3>
			<p className={MUTED}>{t(
				`Det här öppnar en ny ${label}. Läraren läser kursplanen och utgår från den. Ändra gärna ditt första meddelande.`,
				`This opens a new ${label}. The tutor reads the syllabus and works from it. Edit your opening message as you like.`,
			)}</p>
			<Textarea ref={textarea} aria-label="Opening message" rows={6} value={message} onChange={event => setMessage(event.target.value)} className="min-h-32 resize-y" />
			{failure && <p role="alert" className="text-[0.8125rem] text-destructive">{failure}</p>}
			<div className="mt-1 flex justify-end gap-1.5">
				<Button variant="ghost" onClick={onClose}>{t("Avbryt", "Cancel")}</Button>
				<Button disabled={busy} onClick={() => void start()}>{sv ? "Starta" : `Start ${label}`}</Button>
			</div>
		</div>
		<button type="button" aria-label="Close dialog" title="Close" onClick={onClose}
			className="absolute right-2 top-2 z-10 size-7 rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground">
			<svg viewBox="0 0 16 16" className="mx-auto size-3.5" fill="none" stroke="currentColor" strokeWidth="1.5"><path d="M4 4l8 8M12 4l-8 8" /></svg>
		</button>
	</HostDialog>;
}

// ── The tutorial's hand-over ──────────────────────────────────────────────────

type Enrolment = CoursesState["progress"]["enrolments"][number];

/** The course most recently added: the one the tour's first lesson is about. */
export function latestEnrolment(state: CoursesState | null): Enrolment | null {
	const list = state?.progress.enrolments ?? [];
	return list.reduce<Enrolment | null>((latest, e) => (!latest || e.addedAt > latest.addedAt ? e : latest), null);
}

export async function readCoursesState(signal?: AbortSignal): Promise<CoursesState> {
	return api<CoursesState>("state", undefined, signal);
}

/** The Study button's own start dialog for an added course (the tutorial's last
 *  step): the course page is read the same way, so the opening message, the
 *  syllabus version and the session link are exactly the Study button's. */
export function StudyCourseDialog({ enrolment, onClose, onStarted }: { enrolment: Enrolment; onClose: () => void; onStarted: (target: string) => void }) {
	const lang = "en" as Lang;
	const shell = useMemo(() => ({ lang, t: (_sv: string, en: string) => en }), [lang]);
	const [view, setView] = useState<CourseView | null | undefined>(undefined);
	useEffect(() => {
		const controller = new AbortController();
		api<CourseView>("course", { ref: enrolment.ref, term: enrolment.term }, controller.signal).then(setView, () => { if (!controller.signal.aborted) setView(null); });
		return () => controller.abort();
	}, [enrolment.ref, enrolment.term]);
	if (view === undefined) return null;
	// Without the course data, the enrolment still names the course and its syllabus version.
	const subject: Subject = view ? courseSubject(view, lang)
		: { ref: enrolment.ref, term: enrolment.term, code: parseRef(enrolment.ref)?.code ?? enrolment.ref, title: enrolment.title, school: false };
	return <StartDialog shell={shell} subject={subject} kind="teaching" onClose={onClose} onStarted={onStarted} />;
}
