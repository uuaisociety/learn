/**
 * Hosted Course selector (native port of plugins/course-selector, which cannot run in
 * hosted mode). The course-atlas data is shared and read-only (./atlas.ts). Each
 * student's chosen courses and outcome progress live in one sealed
 * record of their own database (`courses:0`, DEK_courses). The tutor gets the same
 * instructions and tools as the plugin gives it; instructions name the student's
 * courses only at their very end, after the text every student shares.
 */
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { Type } from "typebox";
import {
	courseForModel,
	kindLabel,
	parseRef,
	pick,
	resolvePlan,
	refKey,
	refWithTerm,
	resolveRef,
	schoolForModel,
	schoolTitle,
	search,
	tag,
	VERSION,
	type AtlasIndex,
	type Outcome,
	type OutcomeStatus,
	type Ref,
	type Scope,
} from "../../plugins/course-selector/src/atlas.ts";
import { formatHours, recommendedHours, validHours, type CourseBudget, type Hours } from "../../plugins/course-selector/src/budget.ts";
import { enrolmentText, PRACTICE, PROBER, TEACHER } from "../../plugins/course-selector/src/instructions.ts";
import type { CourseView, Hit, SchoolView } from "../../plugins/course-selector/src/protocol.ts";
import { followPlan, readProgress, type Enrolment, type OutcomeMark, type SessionLink } from "../../plugins/course-selector/src/store.ts";
import { ADD_FILES_NOW } from "../../lib/hosted-materials.ts";
import type { ChatRecord } from "../core/contracts.ts";
import { emit } from "../core/events.ts";
import type { PluginToolContext } from "../core/plugins.ts";
import { readBoundedJson } from "../server/custom-provider-body.ts";
import { courseToolLabels } from "../../lib/hosted-tool-labels.ts";
import type { CoursesLang as Lang, CoursesState, OutcomeTotals } from "../../lib/hosted-courses.ts";
import { UNAVAILABLE, atlas, atlasStatus, readCourse, readSchool, readSyllabus } from "./atlas.ts";
import { access, closeDatabases, ids, read, write } from "./db.ts";
import { currentUid } from "./tenant.ts";
import {
	createShelf, deleteShelf, fileRequest, readShelf, sessionMaterials, shelfLink, shelfState, shelfSummary, touchShelf, type ShelfLink,
} from "./materials.ts";
import { askMaterials, currentAnswer, stopAnswer } from "./materials-chat.ts";
import { materialsText, materialTools } from "./materials-tools.ts";

/** The sealed per-student record. The plugin keeps the same data in progress.json and settings.json. */
export interface CoursesRecord {
	version: 1;
	/** Kept for compatibility with the plugin record. Hosted pages and tools use English. */
	lang: Lang;
	enrolments: Enrolment[];
	/** Keyed by `<ref>@<term>[.vN]`, then outcome id (LO3). */
	outcomes: Record<string, Record<string, OutcomeMark>>;
	/** Session id → the syllabus it is about. */
	sessions: Record<string, SessionLink & { startedForCourse?: boolean }>;
	/** A Study session can precede enrolment. Budgets follow the course across versions. */
	budgets?: Record<string, CourseBudget>;
	/** Course materials, keyed by course reference. The shelf's own records only carry its random id. */
	materials?: Record<string, ShelfLink>;
}
export const emptyCourses = (): CoursesRecord => ({ version: 1, lang: "en", enrolments: [], outcomes: {}, sessions: {} });

/** Same pluginId and topic as the plugin's notifications; the page refetches on it. */
export const COURSES_EVENT = { pluginId: "course-selector", topic: "changed" } as const;
const changed = () => emit("plugin-message", COURSES_EVENT);

// ── Student record ───────────────────────────────────────────────────────────

export function readCourses(): CoursesRecord {
	// Older records may still have the desktop plugin's language preference.
	return readProgress({ ...emptyCourses(), ...read<Partial<CoursesRecord>>("courses", "0"), lang: "en" });
}

/** Read, change and write in one transaction. `change` returns false to write nothing. */
function update(change: (record: CoursesRecord) => boolean): boolean {
	return access(db => {
		const record = readCourses();
		if (!change(record)) return false;
		write("courses", "0", record, {}, db);
		return true;
	});
}

function unenrol(ref: string) {
	let shelf: string | undefined;
	update(p => {
		const next = p.enrolments.filter(e => e.ref !== ref);
		shelf = p.materials?.[ref]?.id;
		if (next.length === p.enrolments.length && !shelf) return false;
		p.enrolments = next;
		if (p.budgets) delete p.budgets[ref];
		if (!shelf) return true;
		// Removing the course removes its materials. The page asks first.
		deleteShelf(shelf);
		const { code, title, askedAt, shelves } = p.materials![ref]!;
		p.materials![ref] = { code, title, ...(askedAt && { askedAt }), ...(shelves && { shelves }) };
		return true;
	});
	if (!shelf) return;
	stopAnswer(shelf);
	closeDatabases(currentUid()); // checkpoint, so nothing stays in the WAL
}

// ── Course materials ─────────────────────────────────────────────────────────

const school = (ref: string) => {
	const r = parseRef(ref);
	const index = atlasStatus().atlas?.index;
	return !r || (index ? isSchool(index, r) : r.owner === "skolverket");
};
function changeLink(ref: string, title: string, change: (link: ShelfLink) => void) {
	update(p => {
		change((p.materials ??= {})[ref] ??= shelfLink(ref, title));
		return true;
	});
}

/** The course's shelf, created the first time the student opens it. */
async function openShelf(value: unknown) {
	const r = refOf(value);
	const ref = refKey(r);
	const known = readCourses().materials?.[ref];
	if (!readShelf(known?.id)) {
		const view = await courseView(r, "en");
		if (view.record.kind !== "course") throw new CoursesError("Only courses can have materials.");
		const title = pick(view.record.title, "en") || view.syllabus?.title || view.record.code;
		// The await above may have let another tab create it.
		access(() => {
			if (!readShelf(readCourses().materials?.[ref]?.id)) changeLink(ref, title, link => { link.id = createShelf(link.shelves); link.shelves = (link.shelves ?? 0) + 1; });
		});
	}
	return shelfState(ref, readCourses().materials![ref]!);
}

function materialsOfSession(chatId: string) {
	const progress = readCourses();
	const link = progress.sessions[chatId];
	if (!link || school(link.ref)) return null;
	return sessionMaterials(link.ref, progress.materials?.[link.ref] ?? shelfLink(link.ref, link.title));
}

/** Tools and rules for a session whose course has files. A message there keeps the files. */
export function sessionShelf(chatId: string) {
	const progress = readCourses();
	const link = progress.sessions[chatId];
	const shelf = link && progress.materials?.[link.ref]?.id;
	if (!shelf || !readShelf(shelf)) return null;
	touchShelf(shelf);
	const instructions = materialsText(shelf);
	return instructions ? { shelf, instructions, tools: materialTools(shelf) } : null;
}

/** Whether the tutor should still ask for an old exam: once per course, and only while there are no files. */
function materialsQuestion(progress: CoursesRecord, chatId: string) {
	const link = progress.sessions[chatId];
	if (!link?.startedForCourse || school(link.ref)) return false;
	const known = progress.materials?.[link.ref];
	if (known?.askedAt || readShelf(known?.id)?.files.length) return false;
	// Also in another session: the student may have left that one without an answer.
	const asked = Object.entries(progress.sessions).some(([id, session]) => session.ref === link.ref && session.startedForCourse && read<ChatRecord>("chat", id)?.messages.some(message =>
		message.role === "assistant" && message.content.some(part => part.type === "toolCall" && part.name === "ask_user_question" && JSON.stringify(part.arguments).includes(ADD_FILES_NOW))));
	if (asked) changeLink(link.ref, link.title, entry => { entry.askedAt = new Date().toISOString(); });
	return !asked;
}

const missing = () => Response.json({ error: "Not found" }, { status: 404 });
export async function materialsRequest(request: Request, id: string, path: string[]): Promise<Response> {
	const find = () => Object.entries(readCourses().materials ?? {}).find(([, link]) => link.id === id);
	const [ref, link] = find() ?? [];
	if (!ref || !link || !readShelf(id)) return missing();
	const json = async () => {
		const body = await readBoundedJson(request, 32_768).catch(() => null);
		return body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : null;
	};
	if (!path.length && request.method === "GET") {
		const answering = currentAnswer(id);
		return Response.json({ ...shelfState(ref, link)!, ...(answering !== undefined && { answering }) });
	}
	if (path.length === 1 && request.method === "POST") {
		if (path[0] === "ask") {
			const body = await json();
			const response = askMaterials(id, link, body);
			if (response.ok && body?.watch !== true) changed(); // another tab shows the same answer
			return response;
		}
		if (path[0] === "stop") return stopAnswer(id);
	}
	return fileRequest(request, id, path, {
		granted: () => !!find()?.[1].permittedAt,
		grant: () => changeLink(ref, link.title, entry => { entry.permittedAt ??= new Date().toISOString(); }),
	}, json);
}

/** Set or clear one outcome mark. Returns whether anything changed. */
function mark(key: string, id: string, status: OutcomeStatus | null, by: OutcomeMark["by"], sessionId?: string): boolean {
	return update(p => {
		const marks = (p.outcomes[key] ??= {});
		if (status === null) {
			if (!marks[id]) return false;
			delete marks[id];
		} else {
			if (marks[id]?.status === status) return false;
			marks[id] = { status, at: new Date().toISOString(), by, ...(sessionId ? { sessionId } : {}) };
		}
		if (!Object.keys(marks).length) delete p.outcomes[key];
		return true;
	});
}

/** Remember which syllabus a session is about. Links of sessions that no longer exist are dropped. */
function linkSession(sessionId: string, link: Omit<SessionLink, "at">, startedForCourse = false): boolean {
	if (!sessionId) return false;
	return update(p => {
		const old = p.sessions[sessionId];
		// An incidental syllabus lookup must neither start a budget flow nor redirect one.
		if (old?.startedForCourse && !startedForCourse) return false;
		if (old && old.ref === link.ref && old.term === link.term && !!old.startedForCourse === startedForCourse) return false;
		const live = new Set(ids("chat"));
		for (const id of Object.keys(p.sessions)) if (!live.has(id)) delete p.sessions[id];
		p.sessions[sessionId] = { ...link, ...(startedForCourse ? { startedForCourse } : {}), at: new Date().toISOString() };
		return true;
	});
}

// ── Atlas views (as in the plugin backend) ───────────────────────────────────

const termOrNull = (value: unknown): string | null => {
	if (value === null || value === undefined || value === "") return null;
	if (typeof value === "string" && VERSION.test(value)) return value;
	throw new CoursesError("Not a term like 2025-HT.");
};
const status = (value: unknown): OutcomeStatus | null => {
	if (value === null) return null;
	if (value === "demonstrated" || value === "needs_work") return value;
	throw new CoursesError("Unknown outcome status.");
};
const refOf = (value: unknown): Ref => {
	const r = parseRef(value);
	if (!r) throw new CoursesError("Not a course reference.");
	return r;
};
const ownerName = (idx: AtlasIndex, r: Ref) => idx.owners[`${r.country}/${r.owner}`]?.name ?? { sv: r.owner };
const isSchool = (idx: AtlasIndex, r: Ref) => idx.owners[`${r.country}/${r.owner}`]?.national === true;

/** A message for the student or the tutor; other errors stay generic. */
class CoursesError extends Error {}

async function ready() {
	try { return await atlas(); }
	catch { throw new CoursesError(UNAVAILABLE); }
}

async function courseView(r: Ref, lang: Lang, wanted?: string | null): Promise<CourseView> {
	const { root, index } = await ready();
	const found = await readCourse(root, r);
	if (!found) throw new CoursesError(`The course data has no course ${refKey(r)}.`);
	const requested = wanted ?? r.term;
	const resolved = await resolvePlan(found.record, found.files, lang, requested ?? readCourses().enrolments.find(e => e.ref === refKey(r))?.term,
		file => readSyllabus(found.dir, file));
	if (requested && !resolved.term && found.record.kind === "course") throw new CoursesError("That syllabus version is not available.");
	return { ref: refKey(r), record: found.record, ownerName: ownerName(index, r), ...resolved };
}

async function schoolView(r: Ref): Promise<SchoolView> {
	const { root } = await ready();
	const found = await readSchool(root, r);
	if (!found) throw new CoursesError(`The course data has no school syllabus ${refKey(r)}.`);
	const subjectCode = found.record.subject?.code;
	const parent =
		found.kind === "course" && !found.record.grading_criteria?.length && subjectCode
			? ((await readSchool(root, { ...r, code: subjectCode }))?.record ?? null)
			: null;
	return { ref: refKey(r), kind: found.kind, record: found.record, parent };
}

function hits(idx: AtlasIndex, query: string, scope: Scope, owner?: string, limit = 20): Hit[] {
	return search(idx, query, { scope, owner, limit }).map(({ entry }) => ({
		ref: entry.ref,
		kind: entry.kind,
		code: entry.code,
		title: entry.title,
		owner: entry.owner,
		ownerName: idx.owners[entry.owner]?.name ?? { sv: entry.owner },
		...(entry.credits !== undefined ? { credits: entry.credits, creditSystem: entry.creditSystem } : {}),
		...(entry.cycle ? { cycle: entry.cycle } : {}),
		...(entry.discontinued ? { discontinued: true } : {}),
		...(entry.syllabi ? { syllabi: entry.syllabi } : {}),
	}));
}

export function outcomeTotals(items: Outcome[] | undefined, marks?: Record<string, OutcomeMark>): OutcomeTotals | undefined {
	if (!Array.isArray(items) || !items.every(item => typeof item?.id === "string" && typeof item.text === "string")) return;
	const open = items.filter(item => marks?.[item.id]?.status !== "demonstrated");
	const next = open[0];
	return {
		outcomes: items.length, demonstrated: items.length - open.length,
		nextOpen: next ? { id: next.id, text: next.text } : null,
		ids: items.map(item => item.id),
	};
}

// The public, immutable syllabus is shared. Never cache a student's marks or totals.
const outcomeLists = new WeakMap<AtlasIndex, Map<string, Outcome[]>>();
async function withTotals(index: AtlasIndex | undefined, enrolment: Enrolment, marks: CoursesRecord["outcomes"]) {
	const ref = parseRef(enrolment.ref);
	if (!index || !ref) return enrolment;
	const entry = index.entries.find(e => e.ref === enrolment.ref);
	if (entry && kindLabel(entry.kind)) return { ...enrolment, readOnly: true };
	if (!enrolment.term) return enrolment;
	const key = refWithTerm(ref, enrolment.term);
	let lists = outcomeLists.get(index);
	if (!lists) outcomeLists.set(index, lists = new Map());
	let items = lists.get(key);
	if (!items) {
		try {
			const view = await courseView(ref, "en", enrolment.term);
			items = view.syllabus?.learning_outcomes ?? [];
			lists.set(key, items);
		} catch { return enrolment; } // A retired syllabus need not hide the course.
	}
	return { ...enrolment, totals: outcomeTotals(items, marks?.[key]) };
}

export async function coursesState(): Promise<CoursesState> {
	const { lang, enrolments, outcomes, budgets, materials } = readCourses();
	const shelves = Object.fromEntries(Object.entries(materials ?? {}).flatMap(([ref, link]) => {
		const summary = shelfSummary(link);
		return summary ? [[ref, summary]] : [];
	}));
	const { atlas: loaded, loading, error } = atlasStatus();
	if (!loaded && !loading && !error) void atlas().catch(() => {});
	const index = loaded?.index;
	const counts = { courses: 0, programmes: 0, school: 0, institutions: 0 };
	for (const e of index?.entries ?? []) {
		if (e.kind === "course") counts.courses++;
		else if (e.kind.startsWith("school-")) counts.school++;
		else counts.programmes++;
	}
	counts.institutions = Object.values(index?.owners ?? {}).filter(o => !o.national).length;
	return {
		lang,
		progress: { enrolments: await Promise.all(enrolments.map(e => withTotals(index, e, outcomes))), outcomes, ...(budgets && { budgets }) },
		...(Object.keys(shelves).length && { materials: shelves }),
		source: index ? { label: "course-atlas", counts } : null,
		error: index ? null : error,
		loading: !index && (loading || !error),
		owners: Object.entries(index?.owners ?? {}).map(([id, o]) => ({ id, ...o })),
	};
}

// ── HTTP: /api/hosted/courses/<operation> ────────────────────────────────────

const input = (value: unknown): Record<string, unknown> =>
	value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

async function operation(name: string, i: Record<string, unknown>): Promise<unknown> {
	const lang = readCourses().lang;
	switch (name) {
		case "search": {
			const query = typeof i.query === "string" ? i.query.slice(0, 200) : "";
			const scope: Scope = i.scope === "university" || i.scope === "school" ? i.scope : "all";
			const owner = typeof i.owner === "string" && i.owner ? i.owner : undefined;
			return hits((await ready()).index, query, scope, owner, 40);
		}
		case "course": {
			const r = refOf(i.ref);
			const view = await courseView(r, lang, termOrNull(i.term));
			const { root, index, curricula } = await ready();
			if (view.record.kind === "course") view.partOf = (await curricula.parents(root, index)).get(view.ref);
			else view.curricula = await curricula.page(root, r);
			return view;
		}
		case "school":
			return schoolView(refOf(i.ref));
		case "enrol": {
			const view = await courseView(refOf(i.ref), lang, termOrNull(i.term));
			const existing = readCourses().enrolments.find(e => e.ref === view.ref);
			if (view.record.kind !== "course") throw new CoursesError("Programmes and course packages are read-only.");
			if (view.record.discontinued && !existing) throw new CoursesError("This course has been discontinued.");
			const previous = existing?.term && existing.term !== view.term
				? await courseView(refOf(view.ref), lang, existing.term) : undefined;
			const title = pick(view.record.title, lang) || view.syllabus?.title || view.record.code;
			update(p => {
				followPlan(p, view, title, previous);
				return true;
			});
			break;
		}
		case "unenrol": {
			const ref = refKey(refOf(i.ref));
			const entry = atlasStatus().atlas?.index.entries.find(e => e.ref === ref);
			if (entry && kindLabel(entry.kind)) throw new CoursesError("Programmes and course packages are read-only.");
			// A page opened before the files were added would delete them without asking.
			if (i.files !== true && readShelf(readCourses().materials?.[ref]?.id)?.files.length) {
				changed();
				throw new CoursesError("This course has files now. Choose Remove from my courses again to see what is deleted.");
			}
			unenrol(ref);
			break;
		}
		case "materials": return openShelf(i.ref);
		case "sessionMaterials": return materialsOfSession(String(i.sessionId ?? "")) ?? {};
		case "budget": {
			const ref = refKey(refOf(i.ref));
			update(p => {
				const existing = p.budgets?.[ref];
				if (!existing?.hours) throw new CoursesError("No planned time for this course.");
				if (i.hours === null) delete p.budgets![ref];
				else {
					if (!validHours(i.hours)) throw new CoursesError("Choose a valid range up to 500 hours.");
					existing.hours = i.hours;
					existing.setAt = new Date().toISOString();
				}
				return true;
			});
			break;
		}
		case "mark": {
			const r = refOf(i.ref);
			if (typeof i.id !== "string" || !/^LO\d+$/.test(i.id)) throw new CoursesError("Not a learning outcome id.");
			const view = await courseView(r, lang, termOrNull(i.term));
			if (view.record.kind !== "course" || !view.syllabus?.learning_outcomes?.some(outcome => outcome.id === i.id))
				throw new CoursesError("Not an outcome of this syllabus version.");
			if (!mark(refWithTerm(r, view.term), i.id, status(i.status), "learner")) return coursesState();
			break;
		}
		case "linkSession": {
			const sessionId = typeof i.sessionId === "string" ? i.sessionId : "";
			// Only this student's own sessions can be linked.
			if (!ids("chat").includes(sessionId)) throw new CoursesError("Unknown session.");
			const r = refOf(i.ref);
			const { index } = await ready();
			const view = isSchool(index, r) ? null : await courseView(r, lang, termOrNull(i.term));
			if (view && view.record.kind !== "course") throw new CoursesError("Programmes and course packages are read-only.");
			const term = view?.term ?? null;
			if (!linkSession(sessionId, { ref: refKey(r), term, title: String(i.title ?? "").slice(0, 300) }, true)) return coursesState();
			break;
		}
		case "settings":
			if (i.lang !== "sv" && i.lang !== "en") throw new CoursesError("Unknown language.");
			// A legacy client can still send its preference, but cannot change the hosted language.
			return coursesState();
		default:
			return undefined;
	}
	changed();
	return coursesState();
}

export async function coursesRequest(request: Request, name: string): Promise<Response> {
	if (name === "state" && request.method === "GET") return Response.json(await coursesState());
	if (request.method !== "POST" || !/^(?:search|course|school|enrol|unenrol|budget|mark|linkSession|materials|sessionMaterials|settings)$/.test(name))
		return Response.json({ error: "Not found" }, { status: 404 });
	let body: unknown;
	try { body = await readBoundedJson(request, 4096); }
	catch { return Response.json({ error: "Invalid request" }, { status: 400 }); }
	try {
		return Response.json(await operation(name, input(body)));
	} catch (error) {
		if (error instanceof CoursesError) return Response.json({ error: error.message }, { status: 400 });
		throw error;
	}
}

// ── Tutor: instructions and tools (as the plugin registers them) ──────────────

const text = (value: string, details: unknown = {}) => ({ content: [{ type: "text" as const, text: value }], details });

function marksFor(ref: string, term: string | null) {
	return readCourses().outcomes[term ? `${ref}@${term}` : ref] ?? {};
}

function enrolmentLines(progress: CoursesRecord): string[] {
	return progress.enrolments.map(e => {
		const marks = progress.outcomes[e.term ? `${e.ref}@${e.term}` : e.ref] ?? {};
		const shown = Object.values(marks).filter(m => m.status === "demonstrated").length;
		return `- ${e.title} ${tag(e.term ? `${e.ref}@${e.term}` : e.ref)}${shown ? ` (${shown} outcomes shown so far)` : ""}`;
	});
}

function budgetContext(progress: CoursesRecord, chatId: string, askForMaterials: boolean): string {
	const link = progress.sessions[chatId];
	const lines: string[] = [];
	if (link?.startedForCourse) {
		const key = link.term ? link.ref + "@" + link.term : link.ref;
		lines.push(`Session course: ${JSON.stringify(link.title)} ${tag(key)}. ${progress.budgets?.[link.ref]?.hours ? "Budget saved." : "Budget needed."}${askForMaterials ? " Materials question needed." : ""}`);
	}
	for (const [ref, budget] of Object.entries(progress.budgets ?? {})) {
		if (!budget.hours) continue;
		const term = link?.ref === ref ? link.term : progress.enrolments.find(e => e.ref === ref)?.term;
		const key = term ? ref + "@" + term : ref;
		const marks = Object.entries(progress.outcomes[key] ?? {}).map(([id, mark]) => id + " " + mark.status);
		lines.push(`${tag(key)} planned ${formatHours(budget.hours)} for ${JSON.stringify(budget.goal)}. Outcome marks: ${marks.join(", ") || "none"}.`);
	}
	return lines.length ? "\n" + lines.join("\n") : "";
}

const hour = Type.Number({ exclusiveMinimum: 0, maximum: 500 });
function budgetTool(context: HostedContext): AgentTool<any> {
	return {
		name: "course_budget",
		label: courseToolLabels.course_budget,
		description: "Save the learner’s chosen time for this session’s course. Only use after the learner answers or explicitly requests a change.",
		parameters: Type.Object({
			hours: Type.Union([Type.Array(hour, { minItems: 2, maxItems: 2 }), Type.Null()], {
				description: "[min, max] in hours, equal for an exact number, [40, 500] for 40 h+, or null for not sure.",
			}),
			estimate: hour,
			goal: Type.String({ minLength: 1, maxLength: 500 }),
		}, { additionalProperties: false }),
		execute: async (_id: string, { hours, estimate, goal }: { hours: Hours | null; estimate: number; goal: string }) => {
			if (!Number.isFinite(estimate) || estimate <= 0 || estimate > 500 || (hours !== null && !validHours(hours))
				|| typeof goal !== "string" || !goal.trim() || goal.length > 500) throw new CoursesError("Invalid course time budget.");
			const selected = hours ?? recommendedHours(estimate);
			update(p => {
				const link = p.sessions[context.chatId];
				if (!link?.startedForCourse) throw new CoursesError("This session was not started for a course.");
				if (context.agent === "prober" && p.budgets?.[link.ref]?.hours) throw new CoursesError("This course already has a budget. Use the saved budget.");
				(p.budgets ??= {})[link.ref] = { hours: selected, estimate, goal: goal.trim(), setAt: new Date().toISOString() };
				return true;
			});
			changed();
			return text(`Saved planned time: ${formatHours(selected)}.`, { hours: selected });
		},
	};
}

function tools(context: HostedContext): AgentTool<any>[] {
	const lang = "en";
	const sessionCourse = (r: Ref) => {
		const linked = readCourses().sessions[context.chatId];
		return courseView(r, lang, r.term ?? (linked?.ref === refKey(r) ? linked.term : undefined));
	};
	const findCourses: AgentTool<any> = {
		name: "atlas_find_courses",
		label: courseToolLabels.atlas_find_courses,
		description:
			"Search official university courses and Swedish national school syllabi by code or words in the title (Swedish or English). Returns up to 10 matches with their [atlas:...] reference.",
		parameters: Type.Object(
			{
				query: Type.String({ minLength: 1, maxLength: 200 }),
				scope: Type.Optional(Type.Union([Type.Literal("all"), Type.Literal("university"), Type.Literal("school")])),
			},
			{ additionalProperties: false },
		),
		execute: async (_id: string, params: { query: string; scope?: Scope }) => {
			const { index } = await ready();
			const found = hits(index, params.query, params.scope ?? "all", undefined, 10);
			if (!found.length) return text(`No course matches “${params.query}”.`, { count: 0 });
			const { enrolments, lang } = readCourses();
			const mine = new Set(enrolments.map(e => e.ref));
			return text(
				found
					.map(h => {
						const facts = [
							pick(h.ownerName, lang),
							h.credits !== undefined ? `${h.credits} ${h.creditSystem ?? "hp"}` : "",
							kindLabel(h.kind), h.discontinued ? "Discontinued" : "",
							h.syllabi?.length ? `syllabi from ${h.syllabi.join(", ")}` : h.kind !== "course" ? "" : "no syllabus on file",
						].filter(Boolean);
						return `- ${pick(h.title, lang)} (${h.code}) ${tag(h.ref)}${mine.has(h.ref) ? " (registered)" : ""}: ${facts.join(" · ")}`;
					})
					.join("\n"),
				{ count: found.length },
			);
		},
	};
	const readCourseTool: AgentTool<any> = {
		name: "atlas_read_course",
		label: courseToolLabels.atlas_read_course,
		description:
			"Read a university course's official syllabus: learning outcomes with ids and the learner's progress on each, examination parts, entry requirements, content. Pass the reference from an [atlas:...] tag (e.g. se/uu/1MA013@2025-HT) or a course code. Without a version, the learner's registered version or the one in force is used.",
		parameters: Type.Object({ ref: Type.String({ minLength: 2, maxLength: 120 }) }, { additionalProperties: false }),
		execute: async (_id: string, params: { ref: string }, signal?: AbortSignal) => {
			const { index } = await ready();
			const r = resolveRef(index, params.ref);
			if (!r) throw new Error(`No unique course matches “${params.ref}”; search with atlas_find_courses.`);
			if (isSchool(index, r)) throw new Error("That is a school syllabus; use atlas_read_school_syllabus.");
			const view = await sessionCourse(r);
			if (signal?.aborted) throw new Error("Cancelled");
			const title = pick(view.record.title, lang) || view.syllabus?.title || view.record.code;
			if (view.record.kind === "course" && linkSession(context.chatId, { ref: view.ref, term: view.term, title })) changed();
			return text(
				courseForModel({
					ref: r,
					course: view.record,
					ownerName: pick(view.ownerName, lang),
					syllabus: view.syllabus,
					terms: view.terms, term: view.term, plans: view.plans, fallback: view.fallback, originalUrl: view.originalUrl,
					marks: marksFor(view.ref, view.term),
					lang,
					untranslated: view.untranslated,
				}),
				{ ref: view.ref, term: view.term },
			);
		},
	};
	const readSchoolTool: AgentTool<any> = {
		name: "atlas_read_school_syllabus",
		label: courseToolLabels.atlas_read_school_syllabus,
		description:
			"Read a Swedish national school syllabus (Skolverket): purpose, central content and grading criteria for E, C and A. Pass the reference from an [atlas:...] tag (e.g. se/skolverket/MATE1C00X) or a code such as MATMAT01c.",
		parameters: Type.Object({ ref: Type.String({ minLength: 2, maxLength: 120 }) }, { additionalProperties: false }),
		execute: async (_id: string, params: { ref: string }) => {
			const { index } = await ready();
			const r = resolveRef(index, params.ref);
			if (!r || !isSchool(index, r)) throw new Error(`No school syllabus matches “${params.ref}”; search with atlas_find_courses.`);
			const view = await schoolView(r);
			const title = pick(schoolTitle(view.record), "sv");
			if (linkSession(context.chatId, { ref: view.ref, term: null, title })) changed();
			return text(schoolForModel({ ref: r, record: view.record, parent: view.parent, kind: view.kind }), { ref: view.ref });
		},
	};
	const recordOutcome: AgentTool<any> = {
		name: "atlas_record_outcome",
		label: courseToolLabels.atlas_record_outcome,
		description:
			"Record that the learner has demonstrated a course's learning outcome (or still needs work on it), once their answers or solved problems show it. Shown to the learner on the course page.",
		parameters: Type.Object(
			{
				ref: Type.String({ minLength: 2, maxLength: 120, description: "Course reference, e.g. se/uu/1MA013@2025-HT" }),
				outcome: Type.String({ pattern: "^LO\\d+$", description: "Outcome id, e.g. LO3" }),
				status: Type.Union([Type.Literal("demonstrated"), Type.Literal("needs_work")]),
			},
			{ additionalProperties: false },
		),
		execute: async (_id: string, params: { ref: string; outcome: string; status: OutcomeStatus }) => {
			const { index } = await ready();
			const r = resolveRef(index, params.ref);
			if (!r || isSchool(index, r)) throw new Error("Outcomes are recorded for university courses; pass a course reference.");
			const view = await sessionCourse(r);
			const outcome = view.syllabus?.learning_outcomes?.find(o => o.id === params.outcome);
			if (view.record.kind !== "course" || !outcome) throw new Error(`${params.outcome} is not an outcome of this syllabus version.`);
			const link = readCourses().sessions[context.chatId];
			if (link?.startedForCourse && link.ref !== view.ref) throw new Error(`This session is about ${link.ref}. Record only its outcomes here.`);
			mark(refWithTerm(r, view.term), outcome.id, params.status, "tutor", context.chatId);
			changed();
			const marks = marksFor(view.ref, view.term);
			const total = view.syllabus?.learning_outcomes?.length ?? 0;
			const shown = Object.values(marks).filter(m => m.status === "demonstrated").length;
			return text(`Recorded ${outcome.id} as ${params.status.replace("_", " ")}. The learner has now shown ${shown} of ${total} outcomes.`, {
				ref: view.ref,
				outcome: outcome.id,
				status: params.status,
			});
		},
	};
	const available = [findCourses, readCourseTool, readSchoolTool];
	if (context.agent !== "prober") available.push(recordOutcome);
	if (context.agent === "prober" || context.agent === "teacher") available.push(budgetTool(context));
	return available;
}

/** Tool names the hosted allowlist admits (src/hosted/provider.ts). */
export const COURSE_TOOLS = ["atlas_find_courses", "atlas_read_course", "atlas_read_school_syllabus", "atlas_record_outcome", "course_budget"] as const;

type HostedContext = Pick<PluginToolContext, "chatId" | "agent">;
const ROLE_TEXT = { prober: PROBER, teacher: TEACHER, practice: PRACTICE } as const;

/**
 * Per-turn contributions for main session agents, in the shape the plugin host returns.
 * The role text is identical for every student; the student's courses follow it at the
 * end of the system prompt, so the shared prompt prefix stays byte-identical (plan §4.6).
 */
export function hostedCourseContributions(context: HostedContext, reservedToolNames: readonly string[]) {
	if (context.agent === "free") return { instructions: [], tools: [] };
	const role = ROLE_TEXT[context.agent];
	const own = tools(context).filter(tool => !reservedToolNames.includes(tool.name));
	const progress = readCourses();
	const budget = context.agent === "practice" ? ""
		: budgetContext(progress, context.chatId, context.agent === "prober" && materialsQuestion(progress, context.chatId));
	const materials = sessionShelf(context.chatId);
	return {
		instructions: [role + enrolmentText(enrolmentLines(progress)) + budget, ...(materials ? [materials.instructions] : [])],
		tools: [...own, ...materials?.tools ?? []],
	};
}
