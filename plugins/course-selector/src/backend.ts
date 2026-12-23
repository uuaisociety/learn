/**
 * Course Atlas plugin backend: loads course-atlas data (a local checkout or a GitHub
 * repository), indexes it for search, keeps the learner's courses and outcome
 * progress, and gives LearnHarness's prober, teacher and practice agents tools to
 * read syllabi and record which learning outcomes the learner has shown.
 */
import fs from "node:fs";
import type { PluginBackendContext, PluginToolContext } from "learnharness-plugin-api";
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
  type OutcomeStatus,
  type Ref,
  type Scope,
} from "./atlas.ts";
import { buildIndex, curricula, readCourse, readSchool, readSyllabus } from "./data.ts";
import { enrolmentText, PRACTICE, PROBER, TEACHER } from "./instructions.ts";
import { CHANGED_TOPIC, type CourseView, type Hit, type SchoolView, type SessionInfo, type State } from "./protocol.ts";
import {
  checkFolder,
  downloadSnapshot,
  folderSnapshot,
  GIT_REF,
  githubSnapshot,
  latestCommit,
  REPO,
  type Snapshot,
} from "./source.ts";
import { Store, type Settings } from "./store.ts";

const DAY = 24 * 60 * 60 * 1000;
const FOLDER_RECHECK = 60 * 1000;

const input = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
const text = (value: string, details: unknown = {}) => ({ content: [{ type: "text" as const, text: value }], details });
const termOrNull = (value: unknown): string | null => {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "string" && VERSION.test(value)) return value;
  throw new Error("Not a term like 2025-HT.");
};
const status = (value: unknown): OutcomeStatus | null => {
  if (value === null) return null;
  if (value === "demonstrated" || value === "needs_work") return value;
  throw new Error("Unknown outcome status.");
};

// ── Hosted mode (UUAIS Learning System) ─────────────────────────────────────────
// The data is baked into the server image (UUAIS_ATLAS_DIR) and identical for every
// student, so the snapshot and the search index are computed once per process and
// shared; nothing derived from public data is written into students' encrypted stores.
const HOSTED_ATLAS = process.env.UUAIS_ATLAS_DIR?.trim() || null;
type HostedCache = { snapshot?: Promise<Snapshot>; index?: Promise<AtlasIndex> };
const hostedCache: HostedCache = ((globalThis as { __uuaisCourseSelector?: HostedCache }).__uuaisCourseSelector ??= {});
function hostedSnapshot(): Promise<Snapshot> {
  hostedCache.snapshot ??= folderSnapshot(HOSTED_ATLAS!).catch((e) => { hostedCache.snapshot = undefined; throw e; });
  return hostedCache.snapshot;
}
function hostedIndex(snap: Snapshot): Promise<AtlasIndex> {
  hostedCache.index ??= buildIndex(snap.root, snap.revision).catch((e) => { hostedCache.index = undefined; throw e; });
  return hostedCache.index;
}

export function activate(ctx: PluginBackendContext) {
  const store = new Store(ctx.dataDirectory);
  let settings = store.settings();
  let snapshot: Snapshot | null = null;
  let index: AtlasIndex | null = null;
  let error: string | null = null;
  let loading: Promise<void> | null = null;
  let checkedFolderAt = 0;
  const notify = () => ctx.events.emit(CHANGED_TOPIC, {});

  // ── Data ─────────────────────────────────────────────────────────────────────

  async function locate(force: boolean): Promise<Snapshot> {
    if (HOSTED_ATLAS) return hostedSnapshot();
    if (settings.source === "folder") return folderSnapshot(settings.folder);
    const { repo, ref } = settings;
    if (!REPO.test(repo)) throw new Error("Choose a GitHub repository (owner/name) in the plugin's settings.");
    const saved = store.github();
    const same = saved && saved.repo === repo && saved.ref === ref && fs.existsSync(githubSnapshot(store.snapshotsDir, repo, ref, saved.sha, "").root);
    if (same && !force && Date.now() - Date.parse(saved.checkedAt) < DAY)
      return githubSnapshot(store.snapshotsDir, repo, ref, saved.sha, saved.updatedAt);
    let sha: string;
    try {
      sha = await latestCommit(repo, ref, ctx.signal);
    } catch (e) {
      if (!same) throw e;
      error = `Could not check GitHub for updates (${(e as Error).message}); using the copy from ${saved.updatedAt.slice(0, 10)}.`;
      return githubSnapshot(store.snapshotsDir, repo, ref, saved.sha, saved.updatedAt);
    }
    const now = new Date().toISOString();
    if (same && saved.sha === sha) {
      store.saveGithub({ ...saved, checkedAt: now });
      return githubSnapshot(store.snapshotsDir, repo, ref, sha, saved.updatedAt);
    }
    const snap = await downloadSnapshot(store.snapshotsDir, repo, ref, sha, ctx.signal);
    store.saveGithub({ repo, ref, sha, updatedAt: snap.updatedAt, checkedAt: now });
    return snap;
  }

  async function reload(force: boolean) {
    error = null;
    const snap = await locate(force);
    if (ctx.signal.aborted) return;
    if (HOSTED_ATLAS) {
      index = await hostedIndex(snap);
    } else if (!index || index.revision !== snap.revision) {
      const next = store.index(snap.revision) ?? (await buildIndex(snap.root, snap.revision, ctx.signal));
      if (ctx.signal.aborted) return;
      store.saveIndex(next);
      index = next;
      void curricula.parents(snap.root, next);
    }
    snapshot = snap;
    checkedFolderAt = Date.now();
  }

  /** Load or refresh the data; concurrent callers share one load. */
  function ensure(force = false): Promise<void> {
    const stale = !HOSTED_ATLAS && settings.source === "folder" && Date.now() - checkedFolderAt > FOLDER_RECHECK;
    if (!force && index && snapshot && !stale) return Promise.resolve();
    if (loading) return loading;
    const task = reload(force)
      .catch((e: Error) => {
        snapshot = null;
        index = null;
        error = e.message;
      })
      .finally(() => {
        loading = null;
        refreshContributions();
        notify();
      });
    loading = task;
    notify();
    return task;
  }

  async function ready(): Promise<{ snap: Snapshot; idx: AtlasIndex }> {
    await ensure();
    if (!snapshot || !index) throw new Error(error ?? "No course-atlas data source is set up yet. Choose one in Settings → Course selector.");
    return { snap: snapshot, idx: index };
  }

  const ownerName = (idx: AtlasIndex, r: Ref) => idx.owners[`${r.country}/${r.owner}`]?.name ?? { sv: r.owner };

  function enrolmentTerm(ref: string): string | null {
    return store.progress().enrolments.find((e) => e.ref === ref)?.term ?? null;
  }

  async function courseView(r: Ref, wanted?: string | null): Promise<CourseView> {
    const { snap, idx } = await ready();
    const found = await readCourse(snap.root, r);
    if (!found) throw new Error(`The course data has no course ${refKey(r)}.`);
    const requested = wanted ?? r.term;
    const resolved = await resolvePlan(found.record, found.files, settings.lang, requested ?? enrolmentTerm(refKey(r)),
      file => readSyllabus(snap.root, r, file));
    if (requested && !resolved.term && found.record.kind === "course") throw new Error("That syllabus version is not available.");
    return { ref: refKey(r), record: found.record, ownerName: ownerName(idx, r), ...resolved };
  }

  async function schoolView(r: Ref): Promise<SchoolView> {
    const { snap } = await ready();
    const found = await readSchool(snap.root, r);
    if (!found) throw new Error(`The course data has no school syllabus ${refKey(r)}.`);
    const subjectCode = found.record.subject?.code;
    const parent =
      found.kind === "course" && !found.record.grading_criteria?.length && subjectCode
        ? ((await readSchool(snap.root, { ...r, code: subjectCode }))?.record ?? null)
        : null;
    return { ref: refKey(r), kind: found.kind, record: found.record, parent };
  }

  const isSchool = (idx: AtlasIndex, r: Ref) => idx.owners[`${r.country}/${r.owner}`]?.national === true;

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

  function state(): State {
    const progress = store.progress();
    const linked = new Set(Object.keys(progress.sessions));
    const sessions: Record<string, SessionInfo> = {};
    if (linked.size)
      for (const s of ctx.learning.listSessions())
        if (linked.has(s.id)) sessions[s.id] = { title: s.title, kind: s.kind === "practice" ? "practice" : "teaching", updatedAt: s.updatedAt };
    const counts = { courses: 0, programmes: 0, school: 0, institutions: 0 };
    for (const e of index?.entries ?? []) {
      if (e.kind === "course") counts.courses++;
      else if (e.kind.startsWith("school-")) counts.school++;
      else counts.programmes++;
    }
    counts.institutions = Object.values(index?.owners ?? {}).filter((o) => !o.national).length;
    return {
      settings,
      progress,
      source: snapshot && index ? { label: snapshot.label, updatedAt: snapshot.updatedAt, counts } : null,
      error,
      loading: loading !== null,
      sessions,
      owners: Object.entries(index?.owners ?? {}).map(([id, o]) => ({ id, ...o })),
    };
  }

  // ── Frontend operations ─────────────────────────────────────────────────────

  const refOf = (value: unknown): Ref => {
    const r = parseRef(value);
    if (!r) throw new Error("Not a course reference.");
    return r;
  };

  ctx.handle("state", () => state());
  ctx.handle("refresh", async () => {
    await ensure(true);
    return state();
  });
  ctx.handle("search", async (raw) => {
    const i = input(raw);
    const query = typeof i.query === "string" ? i.query.slice(0, 200) : "";
    const scope: Scope = i.scope === "university" || i.scope === "school" ? i.scope : "all";
    const owner = typeof i.owner === "string" && i.owner ? i.owner : undefined;
    const { idx } = await ready();
    return hits(idx, query, scope, owner, 40);
  });
  ctx.handle("course", async (raw) => {
    const i = input(raw);
    const r = refOf(i.ref);
    const view = await courseView(r, termOrNull(i.term));
    const { snap, idx } = await ready();
    if (view.record.kind === "course") view.partOf = (await curricula.parents(snap.root, idx)).get(view.ref);
    else view.curricula = await curricula.page(snap.root, r);
    return view;
  });
  ctx.handle("school", (raw) => schoolView(refOf(input(raw).ref)));
  ctx.handle("enrol", async (raw) => {
    const i = input(raw);
    const r = refOf(i.ref);
    const view = await courseView(r, termOrNull(i.term));
    const existing = store.progress().enrolments.find(e => e.ref === view.ref);
    if (view.record.kind !== "course") throw new Error("Programmes and course packages are read-only.");
    if (view.record.discontinued && !existing) throw new Error("This course has been discontinued.");
    const previous = existing?.term && existing.term !== view.term
      ? await courseView(refOf(view.ref), existing.term) : undefined;
    const title = pick(view.record.title, settings.lang) || view.syllabus?.title || view.record.code;
    store.enrol(view, title, previous);
    changed();
    return state();
  });
  ctx.handle("unenrol", (raw) => {
    const ref = refKey(refOf(input(raw).ref));
    const entry = index?.entries.find(e => e.ref === ref);
    if (entry && kindLabel(entry.kind)) throw new Error("Programmes and course packages are read-only.");
    store.unenrol(ref);
    changed();
    return state();
  });
  ctx.handle("budget", (raw) => {
    const i = input(raw);
    store.changeBudget(refKey(refOf(i.ref)), i.hours);
    changed();
    return state();
  });
  ctx.handle("mark", async (raw) => {
    const i = input(raw);
    const r = refOf(i.ref);
    const view = await courseView(r, termOrNull(i.term));
    if (typeof i.id !== "string" || !/^LO\d+$/.test(i.id)) throw new Error("Not a learning outcome id.");
    if (view.record.kind !== "course" || !view.syllabus?.learning_outcomes?.some(o => o.id === i.id)) throw new Error("Not an outcome of this syllabus version.");
    if (store.mark(refWithTerm(r, view.term), i.id, status(i.status), "learner")) changed();
    return state();
  });
  ctx.handle("linkSession", async (raw) => {
    const i = input(raw);
    const r = refOf(i.ref);
    const { idx } = await ready();
    const view = isSchool(idx, r) ? null : await courseView(r, termOrNull(i.term));
    if (view && view.record.kind !== "course") throw new Error("Programmes and course packages are read-only.");
    if (store.linkSession(String(i.sessionId ?? ""), { ref: refKey(r), term: view?.term ?? null, title: String(i.title ?? "") })) changed();
    return state();
  });
  ctx.handle("saveSettings", async (raw) => {
    const i = input(raw);
    const next: Settings = { ...settings };
    if (i.source === "folder" || i.source === "github") next.source = i.source;
    if (typeof i.folder === "string") {
      const problem = i.folder.trim() ? checkFolder(i.folder.trim()) : null;
      if (problem) throw new Error(problem);
      next.folder = i.folder.trim();
    }
    if (typeof i.repo === "string") {
      if (i.repo.trim() && !REPO.test(i.repo.trim())) throw new Error("Write the repository as owner/name.");
      next.repo = i.repo.trim();
    }
    if (typeof i.ref === "string") {
      if (!GIT_REF.test(i.ref.trim())) throw new Error("Not a valid branch or tag name.");
      next.ref = i.ref.trim();
    }
    if (i.lang === "sv" || i.lang === "en") next.lang = i.lang;
    if (typeof i.agentTools === "boolean") next.agentTools = i.agentTools;
    const sourceChanged = next.source !== settings.source || next.folder !== settings.folder || next.repo !== settings.repo || next.ref !== settings.ref;
    store.saveSettings(next);
    settings = next;
    if (sourceChanged) {
      snapshot = null;
      index = null;
      void ensure(true);
    }
    changed();
    return state();
  });

  // ── Agent tools ─────────────────────────────────────────────────────────────

  function marksFor(ref: string, term: string | null) {
    return store.progress().outcomes[term ? `${ref}@${term}` : ref] ?? {};
  }

  function tools(context: PluginToolContext) {
    const findCourses = {
      name: "atlas_find_courses",
      label: "Search courses",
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
        const { idx } = await ready();
        const found = hits(idx, params.query, params.scope ?? "all", undefined, 10);
        if (!found.length) return text(`No course matches “${params.query}”.`, { count: 0 });
        const mine = new Set(store.progress().enrolments.map((e) => e.ref));
        return text(
          found
            .map((h) => {
              const facts = [
                pick(h.ownerName, settings.lang),
                h.credits !== undefined ? `${h.credits} ${h.creditSystem ?? "hp"}` : "",
                kindLabel(h.kind), h.discontinued ? "Discontinued" : "",
                h.syllabi?.length ? `syllabi from ${h.syllabi.join(", ")}` : h.kind !== "course" ? "" : "no syllabus on file",
              ].filter(Boolean);
              return `- ${pick(h.title, settings.lang)} (${h.code}) ${tag(h.ref)}${mine.has(h.ref) ? " (registered)" : ""}: ${facts.join(" · ")}`;
            })
            .join("\n"),
          { count: found.length },
        );
      },
    };
    const readCourseTool = {
      name: "atlas_read_course",
      label: "Read course syllabus",
      description:
        "Read a university course's official syllabus: learning outcomes with ids and the learner's progress on each, examination parts, entry requirements, content. Pass the reference from an [atlas:...] tag (e.g. se/uu/1MA013@2025-HT) or a course code. Without a version, the learner's registered version or the one in force is used.",
      parameters: Type.Object({ ref: Type.String({ minLength: 2, maxLength: 120 }) }, { additionalProperties: false }),
      execute: async (_id: string, params: { ref: string }, signal?: AbortSignal) => {
        const { idx } = await ready();
        const r = resolveRef(idx, params.ref);
        if (!r) throw new Error(`No unique course matches “${params.ref}”; search with atlas_find_courses.`);
        if (isSchool(idx, r)) throw new Error("That is a school syllabus; use atlas_read_school_syllabus.");
        const linked = store.progress().sessions[context.chatId];
        const view = await courseView(r, r.term ?? (linked?.ref === refKey(r) ? linked.term : undefined));
        if (signal?.aborted || ctx.signal.aborted) throw new Error("Cancelled");
        const title = pick(view.record.title, settings.lang) || view.syllabus?.title || view.record.code;
        if (view.record.kind === "course" && store.linkSession(context.chatId, { ref: view.ref, term: view.term, title })) notify();
        return text(
          courseForModel({
            ref: r,
            course: view.record,
            ownerName: pick(view.ownerName, settings.lang),
            syllabus: view.syllabus,
            terms: view.terms, term: view.term, plans: view.plans, fallback: view.fallback, originalUrl: view.originalUrl,
            marks: marksFor(view.ref, view.term),
            lang: settings.lang,
            untranslated: view.untranslated,
          }),
          { ref: view.ref, term: view.term },
        );
      },
    };
    const readSchoolTool = {
      name: "atlas_read_school_syllabus",
      label: "Read school syllabus",
      description:
        "Read a Swedish national school syllabus (Skolverket): purpose, central content and grading criteria for E, C and A. Pass the reference from an [atlas:...] tag (e.g. se/skolverket/MATE1C00X) or a code such as MATMAT01c.",
      parameters: Type.Object({ ref: Type.String({ minLength: 2, maxLength: 120 }) }, { additionalProperties: false }),
      execute: async (_id: string, params: { ref: string }) => {
        const { idx } = await ready();
        const r = resolveRef(idx, params.ref);
        if (!r || !isSchool(idx, r)) throw new Error(`No school syllabus matches “${params.ref}”; search with atlas_find_courses.`);
        const view = await schoolView(r);
        const title = pick(schoolTitle(view.record), "sv");
        if (store.linkSession(context.chatId, { ref: view.ref, term: null, title })) notify();
        return text(schoolForModel({ ref: r, record: view.record, parent: view.parent, kind: view.kind }), { ref: view.ref });
      },
    };
    const recordOutcome = {
      name: "atlas_record_outcome",
      label: "Record learning outcome",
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
        const { idx } = await ready();
        const r = resolveRef(idx, params.ref);
        if (!r || isSchool(idx, r)) throw new Error("Outcomes are recorded for university courses; pass a course reference.");
        const linked = store.progress().sessions[context.chatId];
        const view = await courseView(r, r.term ?? (linked?.ref === refKey(r) ? linked.term : undefined));
        const outcome = view.syllabus?.learning_outcomes?.find((o) => o.id === params.outcome);
        if (view.record.kind !== "course" || !outcome) throw new Error(`${params.outcome} is not an outcome of this syllabus version.`);
        store.mark(refWithTerm(r, view.term), outcome.id, params.status, "tutor", context.chatId);
        changed();
        const marks = marksFor(view.ref, view.term);
        const total = view.syllabus?.learning_outcomes?.length ?? 0;
        const shown = Object.values(marks).filter((m) => m.status === "demonstrated").length;
        return text(`Recorded ${outcome.id} as ${params.status.replace("_", " ")}. The learner has now shown ${shown} of ${total} outcomes.`, {
          ref: view.ref,
          outcome: outcome.id,
          status: params.status,
        });
      },
    };
    if (context.agent === "prober") return [findCourses, readCourseTool, readSchoolTool];
    return [findCourses, readCourseTool, readSchoolTool, recordOutcome];
  }

  // ── Contributions ───────────────────────────────────────────────────────────

  let contributions: (() => void)[] = [];
  let contributionKey = "";

  function enrolmentLines(): string[] {
    const progress = store.progress();
    return progress.enrolments.map((e) => {
      const marks = progress.outcomes[e.term ? `${e.ref}@${e.term}` : e.ref] ?? {};
      const shown = Object.values(marks).filter((m) => m.status === "demonstrated").length;
      return `- ${e.title} ${tag(e.term ? `${e.ref}@${e.term}` : e.ref)}${shown ? ` (${shown} outcomes shown so far)` : ""}`;
    });
  }

  /** (Re)register instructions and tools; instructions carry the learner's courses. */
  function refreshContributions() {
    const on = settings.agentTools && !ctx.signal.aborted;
    const extra = on ? enrolmentText(enrolmentLines()) : "";
    const key = `${on}:${extra}`;
    if (key === contributionKey) return;
    contributionKey = key;
    for (const off of contributions) off();
    contributions = [];
    if (!on) return;
    contributions = [
      ctx.registerInstructions({ agents: ["prober"], text: PROBER + extra }),
      ctx.registerInstructions({ agents: ["teacher"], text: TEACHER + extra }),
      ctx.registerInstructions({ agents: ["practice"], text: PRACTICE + extra }),
      ctx.registerTools({ agents: ["prober", "teacher", "practice"], create: tools }),
    ];
  }

  function changed() {
    refreshContributions();
    notify();
  }

  refreshContributions();
  void ensure();
  ctx.cleanup(() => {
    contributionKey = "";
    for (const off of contributions) off();
    contributions = [];
  });
}
