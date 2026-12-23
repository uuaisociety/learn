/**
 * The plugin's own files in its data directory: settings, the learner's courses and
 * outcome progress, the GitHub snapshot it last downloaded, and a search-index cache.
 * Writes are atomic (temporary file, then rename).
 */
import fs from "node:fs";
import path from "node:path";
import type { AtlasIndex, OutcomeStatus } from "./atlas.ts";
import { validHours, type CourseBudget } from "./budget.ts";
import type { CourseView } from "./protocol.ts";
import { INDEX_VERSION, variantOf } from "./atlas.ts";

export type SourceKind = "folder" | "github";
export interface Settings {
  source: SourceKind;
  folder: string;
  repo: string;
  ref: string;
  /** Preferred syllabus language. */
  lang: "sv" | "en";
  agentTools: boolean;
}
/** The public course-atlas repository: a fresh install works anywhere with no setup. */
export const DEFAULT_REPO = "All-Light/course-atlas";
export const DEFAULT_SETTINGS: Settings = {
  source: "github",
  folder: "",
  repo: DEFAULT_REPO,
  ref: "main",
  lang: "en",
  agentTools: true,
};

export interface Enrolment {
  ref: string; // se/uu/1MA013
  /** Syllabus version the learner follows; null means "the one in force". */
  term: string | null;
  variant?: number;
  title: string;
  addedAt: string;
}
export interface OutcomeMark {
  status: OutcomeStatus;
  at: string;
  by: "tutor" | "learner";
  sessionId?: string;
}
export interface SessionLink {
  ref: string;
  term: string | null;
  variant?: number;
  title: string;
  at: string;
}
export interface Progress {
  budgets?: Record<string, CourseBudget>;
  enrolments: Enrolment[];
  /** Keyed by `<ref>@<term>[.vN]`, then outcome id (LO3). */
  outcomes: Record<string, Record<string, OutcomeMark>>;
  /** LearnHarness session id → the syllabus it is about. */
  sessions: Record<string, SessionLink>;
}
export interface GithubState {
  repo: string;
  ref: string;
  sha: string;
  updatedAt: string;
  checkedAt: string;
}

const emptyProgress = (): Progress => ({ enrolments: [], outcomes: {}, sessions: {} });

/** Legacy terms are the original filename stem, so outcome keys need no
 * rewrite. Materialise the variant on links as they enter the application. */
export function readProgress<T extends Progress>(record: T): T {
  for (const link of [...record.enrolments, ...Object.values(record.sessions)]) {
    if (link.term) link.variant = variantOf(link.term);
  }
  return record;
}

const normalise = (text: string) => text.normalize("NFC").trim().replace(/\s+/gu, " ").toLowerCase();

/** Copy evidence by wording, never by position. Returning to a version
 * preserves its own marks, including marks changed since the first switch. */
export function followPlan(p: Progress, view: CourseView, title: string, previous?: CourseView) {
  const { ref, term } = view;
  const existing = p.enrolments.find(e => e.ref === ref);
  if (previous?.term && term && previous.term !== term && existing?.term === previous.term) {
    const source = p.outcomes[ref + "@" + previous.term] ?? {};
    const byText = new Map((previous.syllabus?.learning_outcomes ?? []).map(o => [normalise(o.text), source[o.id]]));
    for (const o of view.syllabus?.learning_outcomes ?? []) {
      const match = byText.get(normalise(o.text));
      if (match) (p.outcomes[ref + "@" + term] ??= {})[o.id] ??= { ...match };
    }
  }
  const link = { term, title, variant: term ? variantOf(term) : undefined };
  if (existing) Object.assign(existing, link);
  else p.enrolments.push({ ref, ...link, addedAt: new Date().toISOString() });
}

export class Store {
  constructor(readonly dir: string) {
    fs.mkdirSync(dir, { recursive: true });
  }

  get snapshotsDir() {
    return path.join(this.dir, "snapshots");
  }

  private read<T>(name: string, fallback: T): T {
    try {
      return JSON.parse(fs.readFileSync(path.join(this.dir, name), "utf8")) as T;
    } catch {
      return fallback;
    }
  }
  private write(name: string, value: unknown) {
    const file = path.join(this.dir, name);
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(value));
    fs.renameSync(tmp, file);
  }

  settings(): Settings {
    return { ...DEFAULT_SETTINGS, ...this.read<Partial<Settings>>("settings.json", {}) };
  }
  saveSettings(settings: Settings) {
    this.write("settings.json", settings);
  }

  progress(): Progress {
    return readProgress({ ...emptyProgress(), ...this.read<Partial<Progress>>("progress.json", {}) });
  }
  private saveProgress(progress: Progress) {
    this.write("progress.json", progress);
  }

  enrol(view: CourseView, title: string, previous?: CourseView): Progress {
    const p = this.progress();
    followPlan(p, view, title, previous);
    this.saveProgress(p);
    return p;
  }
  unenrol(ref: string): Progress {
    const p = this.progress();
    p.enrolments = p.enrolments.filter((e) => e.ref !== ref);
    if (p.budgets) delete p.budgets[ref];
    this.saveProgress(p);
    return p;
  }

  changeBudget(ref: string, hours: unknown) {
    const p = this.progress();
    const budget = p.budgets?.[ref];
    if (!budget?.hours) throw new Error("No planned time for this course.");
    if (hours === null) delete p.budgets![ref];
    else {
      if (!validHours(hours)) throw new Error("Choose a valid range up to 500 hours.");
      budget.hours = hours;
      budget.setAt = new Date().toISOString();
    }
    this.saveProgress(p);
  }

  /** Set or clear one outcome mark. Returns whether anything changed. */
  mark(key: string, id: string, status: OutcomeStatus | null, by: OutcomeMark["by"], sessionId?: string): boolean {
    const p = this.progress();
    const marks = (p.outcomes[key] ??= {});
    if (status === null) {
      if (!marks[id]) return false;
      delete marks[id];
    } else {
      if (marks[id]?.status === status) return false;
      marks[id] = { status, at: new Date().toISOString(), by, ...(sessionId ? { sessionId } : {}) };
    }
    if (!Object.keys(marks).length) delete p.outcomes[key];
    this.saveProgress(p);
    return true;
  }

  /** Remember which syllabus a session is about. Returns whether anything changed. */
  linkSession(sessionId: string, link: Omit<SessionLink, "at">): boolean {
    if (!sessionId) return false;
    const p = this.progress();
    const old = p.sessions[sessionId];
    if (old && old.ref === link.ref && old.term === link.term) return false;
    p.sessions[sessionId] = { ...link, at: new Date().toISOString() };
    this.saveProgress(p);
    return true;
  }

  github(): GithubState | null {
    return this.read<GithubState | null>("github.json", null);
  }
  saveGithub(state: GithubState) {
    this.write("github.json", state);
  }

  /** The cached index for `revision`, if one was saved. */
  index(revision: string): AtlasIndex | null {
    const cached = this.read<AtlasIndex | null>("index.json", null);
    return cached && cached.version === INDEX_VERSION && cached.revision === revision ? cached : null;
  }
  saveIndex(index: AtlasIndex) {
    this.write("index.json", index);
  }
}
