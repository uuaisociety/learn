/** Shapes exchanged between the frontend and the backend through ctx.call. */
import type { CourseRecord, Plan, EntryKind, LangMap, SchoolRecord, Scope, SyllabusRecord } from "./atlas.ts";
import type { Curriculum } from "./curriculum.ts";
import type { ParentProgramme } from "./curriculum-files.ts";
import type { Progress, Settings } from "./store.ts";

export interface SourceInfo {
  label: string;
  updatedAt: string;
  counts: { courses: number; programmes: number; school: number; institutions: number };
}

export interface SessionInfo {
  title: string;
  kind: "teaching" | "practice";
  updatedAt: string;
}

export interface State {
  settings: Settings;
  progress: Progress;
  /** Null until a data source is set up and loaded. */
  source: SourceInfo | null;
  /** Why the data could not be loaded, if it could not. */
  error: string | null;
  /** True while data is being downloaded or indexed. */
  loading: boolean;
  /** Linked LearnHarness sessions by id; deleted sessions are absent. */
  sessions: Record<string, SessionInfo>;
  owners: { id: string; name: LangMap; national: boolean }[];
}

export interface Hit {
  ref: string;
  kind: EntryKind;
  code: string;
  title: LangMap;
  owner: string;
  ownerName: LangMap;
  credits?: number;
  creditSystem?: string;
  cycle?: string;
  syllabi?: string[];
  discontinued?: boolean;
}
export interface SearchRequest {
  query: string;
  scope?: Scope;
  owner?: string;
}

export interface CourseView {
  curricula?: Curriculum[];
  partOf?: ParentProgramme[];
  ref: string;
  record: CourseRecord;
  ownerName: LangMap;
  plans: Plan[];
  fallback: string[];
  originalUrl?: string;
  /** Publisher and archived version keys, newest first. */
  terms: string[];
  /** Selected filename stem, including any amendment suffix. */
  term: string | null;
  /** Sections in the preferred language plus labelled originals. */
  syllabus: SyllabusRecord | null;
  /** The learner's language version of this term has only the header (not translated). */
  untranslated: boolean;
}
export interface SchoolView {
  ref: string;
  kind: "subject" | "course";
  record: SchoolRecord;
  /** For a Gy25 level: its subject, which holds the grading criteria. */
  parent: SchoolRecord | null;
}

/** Backend → frontend notification topic: settings, data or progress changed. */
export const CHANGED_TOPIC = "changed";
