/**
 * Reading course-atlas data (https://github.com/<owner>/course-atlas, `data/`):
 * record types mirroring its JSON Schemas, references, the search index, syllabus
 * version selection and the Markdown the tutor agents read. Pure (no Node APIs), so
 * the frontend shares it; reading files is in data.ts.
 */

// ── Records (see course-atlas/schema/*.schema.json) ─────────────────────────────

export type LangMap = Partial<Record<string, string>>;

export interface CourseRecord {
  code: string;
  institution: string;
  kind: "course" | "program" | "package";
  title: LangMap;
  credits?: { value: number; system?: string };
  cycle?: string;
  description?: LangMap;
  eligibility?: LangMap;
  urls?: LangMap;
  published_syllabi?: {
    id: string;
    valid_from: string;
    variant: number;
    languages: Record<string, { status: "fetched"; available: boolean } | { status: "failed"; reason: string } | { status: "not_fetched" }>;
  }[];
  offerings?: { first_seen?: string; last_seen?: string; only_in_program?: boolean; languages?: string[] };
  syllabi?: string[];
  discontinued?: boolean;
}

export interface RequirementLeaf {
  kind: string;
  code?: string;
  title?: string;
  name?: string;
  text?: string;
  candidates?: string[];
  unresolved?: boolean;
  concurrent_ok?: boolean;
  credits?: number;
  min?: number;
  field?: string;
}
export interface Requirements {
  alternatives: { all_of: { any_of: RequirementLeaf[] }[] }[];
  equivalent_ok?: boolean;
}
export interface Module {
  name: string;
  credits: number;
  parts?: Module[];
}
export interface Outcome {
  id: string;
  text: string;
  category?: "knowledge" | "skills" | "judgement";
}
export interface FieldInfo {
  method: string;
  score: number;
  decision: "accept" | "provisional" | "review" | "absent";
  reasons?: string[];
}
export interface SyllabusRecord {
  course: string;
  institution: string;
  lang: string;
  valid_from?: string;
  variant?: number;
  title?: string;
  credits?: number;
  level?: { cycle?: string; main_fields?: { field: string; progression?: string }[]; progression?: string[] };
  grading?: string;
  decision?: { by?: string; on?: string };
  learning_outcomes?: Outcome[];
  modules?: Module[];
  prerequisites?: { text: string; requirements?: Requirements };
  sections?: Record<string, string>;
  source: { url: string; sha256: string; id?: string };
  extraction: { pipeline: string; structure?: string; status: string; fields: Record<string, FieldInfo> };
}

export interface SchoolRecord {
  code: string;
  name: { sv: string; en?: string };
  school_types?: string[];
  syllabus_type?: string;
  reform?: string;
  version?: number;
  valid?: { from?: string; to?: string; canceled?: string };
  purpose?: string;
  description?: string;
  central_content?: string[];
  grading_criteria?: { grade?: string; text: string }[];
  courses?: { code: string; name?: string; points?: number }[];
  points?: number;
  subject?: { code?: string; name?: string; version?: number };
  source?: { url?: string; name?: string; publisher?: string; license?: string };
}

// ── References ──────────────────────────────────────────────────────────────────

/** `se/uu/1MA013`, `se/uu/1MA013@2025-HT` or `se/skolverket/MATE1C00X`. */
export interface Ref {
  country: string;
  owner: string; // institution id, or national authority
  code: string;
  term?: string;
}
const REF = /^([a-z]{2})\/([a-z0-9][a-z0-9_-]{0,40})\/([\p{L}\p{N}][\p{L}\p{N}_-]{0,30})(?:@([^@]+))?$/u;
export const TERM = /^\d{4}-(?:VT|HT)$/;

export function parseRef(value: unknown): Ref | null {
  if (typeof value !== "string") return null;
  const m = REF.exec(value.trim().replace(/^\[?atlas:/, "").replace(/\]$/, ""));
  if (!m || (m[4] && !VERSION.test(m[4]))) return null;
  return { country: m[1]!, owner: m[2]!, code: m[3]!, ...(m[4] ? { term: m[4] } : {}) };
}
export const refKey = (r: Ref) => `${r.country}/${r.owner}/${r.code}`;
export const refWithTerm = (r: Ref, term: string | null | undefined) => (term ? `${refKey(r)}@${term}` : refKey(r));
export const tag = (ref: string) => `[atlas:${ref}]`;

// ── Terms ───────────────────────────────────────────────────────────────────────

export function termOf(date: Date): string {
  return `${date.getFullYear()}-${date.getMonth() < 6 ? "VT" : "HT"}`;
}
export function termSortKey(term: string): number {
  term = term.split(".")[0]!;
  if (!TERM.test(term)) return 0;
  return Number(term.slice(0, 4)) * 2 + (term.endsWith("HT") ? 1 : 0);
}
export function termLabel(term: string, lang: string): string {
  const variant = variantOf(term);
  if (variant > 1) {
    const amended = lang === "sv" ? "ändrad" : "amended";
    return `${termLabel(term.split(".")[0]!, lang)} (${amended}${variant > 2 ? " " + (variant - 1) : ""})`;
  }
  if (!TERM.test(term)) return lang === "sv" ? "odaterad" : "undated";
  const year = term.slice(0, 4);
  if (lang === "sv") return `${term.endsWith("HT") ? "hösten" : "våren"} ${year}`;
  return `${term.endsWith("HT") ? "autumn" : "spring"} ${year}`;
}

// ── Syllabus versions ───────────────────────────────────────────────────────────

export interface VersionFile {
  term: string; // "2025-HT" or "undated"
  variant: number;
  lang: string;
  file: string;
}
const VERSION_FILE = /^(\d{4}-(?:VT|HT)|undated)(?:\.v(\d+))?\.([a-z]{2})\.yaml$/;

export function parseVersionFiles(names: string[]): VersionFile[] {
  const out: VersionFile[] = [];
  for (const file of names) {
    const m = VERSION_FILE.exec(file);
    if (m) out.push({ term: m[1]!, variant: m[2] ? Number(m[2]) : 1, lang: m[3]!, file });
  }
  return out.sort((a, b) => termSortKey(b.term) - termSortKey(a.term) || b.variant - a.variant || a.lang.localeCompare(b.lang));
}

/** The filename stem is the durable version key. A legacy bare term always
 * identifies the original, even after an amendment is published. */
export const VERSION = /^(?:\d{4}-(?:VT|HT)|undated)(?:\.v(?:[2-9]|[1-9]\d+))?$/;
export const versionKey = (term: string, variant = 1) => variant === 1 ? term : `${term}.v${variant}`;
export const variantOf = (key: string) => Number(key.split(".v")[1] ?? 1);

export interface Plan {
  key: string;
  status: "Current" | "Older" | "Upcoming" | "Undated";
  available: boolean;
}

export function planVersions(course: Pick<CourseRecord, "published_syllabi">, files: VersionFile[], today = new Date()): Plan[] {
  const local = new Set(files.map(f => versionKey(f.term, f.variant)));
  const available = new Set(files.filter(f => {
    const listing = course.published_syllabi?.find(p => p.valid_from === f.term && p.variant === f.variant);
    const language = listing?.languages[f.lang];
    return !language || (language.status === "fetched" && language.available);
  }).map(f => versionKey(f.term, f.variant)));
  const listed = new Set(course.published_syllabi?.map(p => versionKey(p.valid_from, p.variant)) ?? local);
  const keys = [...new Set([...listed, ...local])].sort((a, b) =>
    termSortKey(b) - termSortKey(a) || variantOf(b) - variantOf(a));
  const now = termSortKey(termOf(today));
  const current = keys.find(k => listed.has(k) && termSortKey(k) > 0 && termSortKey(k) <= now);
  return keys.map(key => ({
    key, available: available.has(key),
    status: !termSortKey(key) ? "Undated" : key === current ? "Current"
      : listed.has(key) && termSortKey(key) > now ? "Upcoming" : "Older",
  }));
}

export function planLabel(key: string, lang: string): string {
  const text = termLabel(key, lang);
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function statusLabel(status: Plan["status"], lang: string) {
  return lang === "sv" ? { Current: "Gällande", Older: "Äldre", Upcoming: "Kommande", Undated: "Odaterad" }[status] : status;
}

export function kindLabel(kind: EntryKind, lang = "en") {
  if (kind === "program") return lang === "sv" ? "Program" : "Programme";
  if (kind === "package") return lang === "sv" ? "Kurspaket" : "Course package";
  return "";
}

export function catalogueText(map: LangMap | undefined, lang: string) {
  const text = pick(map, lang);
  return lang === "en" && !map?.en?.trim() && map?.sv ? `Swedish original\n\n${text}` : text;
}

function selectPlan(plans: Plan[], wanted?: string | null) {
  if (wanted) return plans.find(p => p.key === wanted);
  const current = plans.find(p => p.status === "Current");
  if (current) return current;
  // With no plan in force, preview the nearest upcoming term's latest amendment.
  const next = plans.findLast(p => p.status === "Upcoming");
  if (!next) return plans[0];
  return plans.find(p => p.status === "Upcoming" && termSortKey(p.key) === termSortKey(next.key));
}

/** Never mix languages across amendments. Preserve translated sections even
 * when assessment is the only body text the publisher translated. */
export async function resolvePlan(course: CourseRecord, files: VersionFile[], lang: string,
  wanted: string | null | undefined, read: (file: VersionFile) => Promise<SyllabusRecord>, today = new Date()) {
  const plans = planVersions(course, files, today);
  const plan = selectPlan(plans, wanted);
  const term = plan?.key ?? null;
  const versions = files.filter(f => versionKey(f.term, f.variant) === term);
  const preferred = versions.find(f => f.lang === lang);
  const original = versions.find(f => f.lang === "sv") ?? (preferred ? undefined : versions[0]);
  const primary = preferred ? await read(preferred) : null;
  const other = original && original !== preferred ? await read(original) : null;
  const language = course.published_syllabi?.find(p => versionKey(p.valid_from, p.variant) === term)?.languages[lang];
  const untranslated = Boolean((other && !primary) || primary?.extraction?.status === "untranslated"
    || (language?.status === "fetched" && !language.available));
  const fallback: string[] = [];
  let syllabus = primary ?? other;
  if (other?.lang === "sv" && lang === "en") {
    const translated = untranslated ? undefined : primary;
    const sections = { ...translated?.sections };
    const originalOutcomes = !translated?.learning_outcomes?.length && !sections.learning_outcomes?.trim();
    const entry = primary?.prerequisites?.text || primary?.sections?.entry_requirements;
    const prerequisites = entry ? primary?.prerequisites ?? { text: entry }
      : other.prerequisites ?? (other.sections?.entry_requirements ? { text: other.sections.entry_requirements } : undefined);
    if (!entry && prerequisites) fallback.push("entry_requirements");
    for (const [key, value] of Object.entries(other.sections ?? {})) {
      if (key === "entry_requirements" || (key === "learning_outcomes" && !originalOutcomes)) continue;
      if (!sections[key]?.trim() && value?.trim()) {
        sections[key] = value;
        fallback.push(key);
      }
    }
    if (originalOutcomes && other.learning_outcomes?.length) fallback.push("learning_outcomes");
    const modules = translated?.modules?.length ? translated.modules : other.modules;
    if (modules?.length && modules === other.modules) fallback.push("modules");
    syllabus = { ...(translated ?? other), sections, modules, prerequisites,
      learning_outcomes: originalOutcomes ? other.learning_outcomes : translated?.learning_outcomes };
  }
  if (syllabus && !syllabus.prerequisites?.text && syllabus.sections?.entry_requirements)
    syllabus = { ...syllabus, prerequisites: { text: syllabus.sections.entry_requirements } };
  return { plans, terms: plans.map(p => p.key), term, syllabus, untranslated,
    fallback: [...new Set(fallback)], originalUrl: fallback.length ? other?.source?.url : undefined };
}

/** File-only callers use the same selection and exact amendment matching. */
export function pickVersion(files: VersionFile[], lang: string, wanted?: string | null, today = new Date()): VersionFile | null {
  const key = selectPlan(planVersions({}, files, today), wanted)?.key;
  const matching = files.filter(f => versionKey(f.term, f.variant) === key);
  return matching.find(f => f.lang === lang) ?? matching[0] ?? null;
}

// ── Index ───────────────────────────────────────────────────────────────────────

export type EntryKind = "course" | "program" | "package" | "school-subject" | "school-course";
export interface IndexEntry {
  ref: string;
  kind: EntryKind;
  code: string;
  owner: string;
  title: LangMap;
  credits?: number;
  creditSystem?: string;
  cycle?: string;
  syllabi?: string[];
  discontinued?: boolean;
  lastSeen?: string;
  schoolTypes?: string[];
  validTo?: string;
  /** Normalised text the search matches against. */
  haystack: string;
}
export interface AtlasIndex {
  version: 2;
  revision: string;
  owners: Record<string, { name: LangMap; national: boolean }>;
  entries: IndexEntry[];
}
export const INDEX_VERSION = 2;

/** Lower case without diacritics, so "overforing" finds "överföring". */
export function fold(text: string): string {
  return text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
}

export function authorityName(id: string): string {
  return id === "skolverket" ? "Skolverket" : id;
}

/** Gy25 levels are named "Nivå 1c" within their subject; show "Matematik nivå 1c". */
export function schoolTitle(s: SchoolRecord): LangMap {
  const sv = s.name?.sv ?? s.code;
  const named = /^nivå(?:\s|$)/iu.test(sv) && s.subject?.name ? `${s.subject.name} ${sv.toLowerCase()}` : sv;
  return { sv: named, ...(s.name?.en ? { en: s.name.en } : {}) };
}

export type Scope = "all" | "university" | "school";
export interface SearchHit {
  entry: IndexEntry;
  score: number;
}

export function search(index: AtlasIndex, query: string, opts: { scope?: Scope; owner?: string; limit?: number } = {}): SearchHit[] {
  const q = fold(query).trim();
  if (!q) return [];
  const tokens = q.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const scope = opts.scope ?? "all";
  const hits: SearchHit[] = [];
  for (const entry of index.entries) {
    const school = entry.kind.startsWith("school-");
    if ((scope === "university" && school) || (scope === "school" && !school)) continue;
    if (opts.owner && entry.owner !== opts.owner) continue;
    const code = fold(entry.code);
    let score = 0;
    if (code === q) score = 100;
    else if (code.startsWith(q)) score = 60;
    if (tokens.length && tokens.every((t) => entry.haystack.includes(t))) {
      score = Math.max(score, 20 + tokens.filter((t) => new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRe(t)}`, "u").test(entry.haystack)).length * 5);
      const title = fold(entry.title.sv ?? entry.title.en ?? "");
      if (title === q) score += 30;
      else if (title.startsWith(q)) score += 15;
    }
    if (!score) continue;
    if (entry.syllabi?.length) score += 2; // something to teach from
    if (entry.kind === "course" || entry.kind === "school-course") score += 1;
    hits.push({ entry, score });
  }
  hits.sort((a, b) => b.score - a.score || (a.entry.title.sv ?? "").localeCompare(b.entry.title.sv ?? "", "sv"));
  return hits.slice(0, opts.limit ?? 20);
}
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Resolve "1MA013", "se/uu/1MA013" or "[atlas:se/uu/1MA013@2025-HT]" to a ref. */
export function resolveRef(index: AtlasIndex, value: string): Ref | null {
  const direct = parseRef(value);
  if (direct) return direct;
  const [code, term, extra] = value.trim().split("@");
  if (extra !== undefined || term === "") return null;
  const matches = index.entries.filter((e) => fold(e.code) === fold(code ?? ""));
  if (matches.length !== 1) return null;
  const r = parseRef(matches[0]!.ref);
  return term ? parseRef(matches[0]!.ref + "@" + term) : r;
}

// ── Presentation ────────────────────────────────────────────────────────────────

export const pick = (m: LangMap | undefined, lang: string): string => (m ? [m[lang], m.sv, m.en, ...Object.values(m)].find(v => v?.trim()) ?? "" : "");

const CYCLE: Record<string, [string, string]> = {
  first: ["grundnivå", "first cycle"],
  second: ["avancerad nivå", "second cycle"],
  third: ["forskarnivå", "third cycle"],
  "first-second": ["grund- och avancerad nivå", "first and second cycle"],
  preparatory: ["förutbildning", "preparatory"],
};
export const cycleLabel = (cycle: string | undefined, lang: string) => (cycle ? CYCLE[cycle]?.[lang === "sv" ? 0 : 1] ?? cycle : "");

const GRADING: Record<string, string> = {
  "U-G": "U/G (fail, pass)",
  "U-G-VG": "U/G/VG (fail, pass, pass with distinction)",
  "U-3-4-5": "U/3/4/5 (fail, 3, 4, 5)",
  "A-F": "A–F (ECTS)",
};
export const gradingLabel = (grading: string | undefined) => (grading ? GRADING[grading] ?? grading : "");

export function leafText(leaf: RequirementLeaf): string {
  switch (leaf.kind) {
    case "course": {
      const name = leaf.title ?? leaf.code ?? "a course";
      const code = leaf.code && leaf.title ? ` (${leaf.code})` : leaf.candidates?.length ? ` (one of ${leaf.candidates.join(", ")})` : "";
      const size = leaf.credits ? `, ${leaf.credits} hp` : "";
      return `${name}${code}${size}${leaf.concurrent_ok ? " (may be taken at the same time)" : ""}`;
    }
    case "school_course":
      return `${leaf.name ?? leaf.code ?? "a school course"} (upper secondary)`;
    case "credits":
      return `at least ${leaf.min ?? "?"} credits${leaf.field ? ` in ${leaf.field}` : ""}`;
    case "basic_eligibility":
      return "general entry requirements (grundläggande behörighet)";
    case "area_eligibility":
      return `area eligibility ${leaf.code ?? ""}`.trim();
    case "program":
      return `admission to ${leaf.name ?? "a programme"}`;
    case "degree":
    case "language":
      return leaf.name ?? leaf.kind;
    default:
      return leaf.text ?? leaf.name ?? leaf.kind;
  }
}

/** Requirements as nested Markdown bullets: options, then AND-groups of OR-choices. */
export function requirementsText(req: Requirements | undefined): string[] {
  if (!req?.alternatives?.length) return [];
  const lines: string[] = [];
  const many = req.alternatives.length > 1;
  req.alternatives.forEach((alt, i) => {
    if (many) lines.push(`- Option ${i + 1}, all of:`);
    for (const group of alt.all_of) {
      const text = group.any_of.map(leafText).join(" **or** ");
      lines.push(`${many ? "  " : ""}- ${text}`);
    }
  });
  if (req.equivalent_ok) lines.push("- (equivalent knowledge is accepted)");
  return lines;
}

export function moduleLines(modules: Module[] | undefined, indent = ""): string[] {
  return (modules ?? []).flatMap((m) => [`${indent}- ${m.name}: ${m.credits} hp`, ...moduleLines(m.parts, `${indent}  `)]);
}

/** Fields the pipeline did not settle, for an honest caveat. */
export function uncertainFields(s: SyllabusRecord): string[] {
  return Object.entries(s.extraction?.fields ?? {})
    .filter(([, f]) => f.decision !== "accept" && f.decision !== "absent")
    .map(([name]) => name.replace(/_/g, " "));
}

/**
 * Whether a syllabus record carries its body (outcomes or content). Institutions often
 * publish an English page with only the header for syllabi they have not translated;
 * course-atlas marks those `untranslated`.
 */
export function hasBody(s: SyllabusRecord): boolean {
  if (s.extraction?.status === "untranslated") return false;
  return Boolean(s.learning_outcomes?.length || s.sections?.content?.trim() || s.sections?.learning_outcomes?.trim());
}

const LANGUAGE: Record<string, string> = { sv: "Swedish", en: "English" };
export const languageName = (lang: string) => LANGUAGE[lang] ?? lang;

export type OutcomeStatus = "demonstrated" | "needs_work";
const SECTION_TITLES: Record<string, string> = {
  content: "Content",
  assessment: "Examination",
  instruction: "Teaching",
  other_directives: "Other directives",
  reading_list: "Reading list",
  transitional: "Transitional provisions",
};

/** The syllabus as the tutor reads it. */
export function courseForModel(args: {
  ref: Ref;
  course: CourseRecord;
  ownerName: string;
  syllabus: SyllabusRecord | null;
  terms: string[];
  plans?: Plan[];
  term?: string | null;
  fallback?: string[];
  originalUrl?: string;
  marks: Record<string, { status: OutcomeStatus }>;
  lang: string;
  /** True when the learner's language version of this syllabus has no body. */
  untranslated?: boolean;
  maxSection?: number;
}): string {
  const { course, syllabus, lang } = args;
  const title = pick(course.title, lang) || syllabus?.title || course.code;
  const term = args.term ?? (syllabus?.valid_from ? versionKey(syllabus.valid_from, syllabus.variant) : undefined);
  const lines = [`# ${title} (${course.code}), ${args.ownerName}`];
  const facts = [
    syllabus?.credits ?? course.credits?.value ? `${syllabus?.credits ?? course.credits?.value} ${course.credits?.system ?? "hp"}` : "",
    cycleLabel(syllabus?.level?.cycle ?? course.cycle, "en"),
    syllabus?.level?.main_fields?.map((f) => `${f.field}${f.progression ? ` ${f.progression}` : ""}`).join(", ") ?? "",
    syllabus?.grading ? `grading ${gradingLabel(syllabus.grading)}` : "",
  ].filter(Boolean);
  if (facts.length) lines.push(facts.join(" · "));
  lines.push(`Reference: ${tag(refWithTerm(args.ref, term))}`);
  const kind = kindLabel(course.kind);
  if (kind) lines.push(kind + ". Catalogue information only. The course list is coming.");
  if (course.discontinued) lines.push("Discontinued");
  if (term) {
    const plan = args.plans?.find(p => p.key === term);
    lines.push(`Course plan: ${planLabel(term, "en")}${plan ? " · " + plan.status : ""}.`);
  }
  const description = catalogueText(course.description, lang);
  if (description) lines.push("", "## Description", description);
  if (!syllabus || kind) {
    if (!kind) lines.push("", "No syllabus is on file for this course plan. Only catalogue facts are available.");
    const eligibility = catalogueText(course.eligibility, lang);
    if (eligibility) lines.push("", "## Entry requirements", eligibility);
    if (course.urls) lines.push("", `Official page: ${pick(course.urls, lang)}`);
    return lines.join("\n");
  }
  if (args.untranslated) {
    lines.push(
      hasBody(syllabus)
        ? `Note: ${args.ownerName} has not translated this syllabus into ${languageName(lang)}; below is the ${languageName(syllabus.lang)} original. Teach in the learner's language and quote outcomes in the original where precision matters.`
        : `Note: this syllabus has not been translated into ${languageName(lang)}, and its original is not in the course data yet: only the header facts below are known. The official syllabus is at ${syllabus.source.url}.`,
    );
  }
  if (args.fallback?.length) lines.push("Swedish original: " + args.fallback.map(k => k.replaceAll("_", " ")).join(", ") + ".");
  if (args.originalUrl && args.originalUrl !== syllabus.source.url) lines.push("Swedish source: " + args.originalUrl);
  const others = args.terms.filter((t) => t !== term);
  lines.push(
    `Syllabus valid from ${term ? termLabel(term, "en") : "an unknown date"}${syllabus.decision?.on ? `, decided ${syllabus.decision.on}` : ""}.` +
      (others.length ? ` Other versions: ${others.join(", ")}.` : ""),
  );
  const outcomes = syllabus.learning_outcomes ?? [];
  if (outcomes.length) {
    const shown = outcomes.filter((o) => args.marks[o.id]?.status === "demonstrated").length;
    lines.push("", `## Learning outcomes (${shown} of ${outcomes.length} shown by the learner)`);
    for (const o of outcomes) {
      const mark = args.marks[o.id]?.status;
      const status = mark === "demonstrated" ? " [shown]" : mark === "needs_work" ? " [needs work]" : "";
      lines.push(`- ${o.id}${o.category ? ` (${o.category})` : ""}: ${o.text}${status}`);
    }
  }
  if (!outcomes.length && syllabus.sections?.learning_outcomes)
    lines.push("", "## Learning outcomes (original text, not tracked)", syllabus.sections.learning_outcomes);
  const modules = moduleLines(syllabus.modules);
  if (modules.length) lines.push("", "## Examination parts", ...modules);
  if (syllabus.prerequisites?.text) {
    lines.push("", "## Entry requirements");
    const structured = requirementsText(syllabus.prerequisites.requirements);
    lines.push(...(structured.length ? structured : []), `Official wording: ${syllabus.prerequisites.text}`);
  }
  const max = args.maxSection ?? 4000;
  for (const [key, heading] of Object.entries(SECTION_TITLES)) {
    const text = syllabus.sections?.[key];
    if (!text) continue;
    lines.push("", `## ${heading}`, text.length > max ? `${text.slice(0, max)} …` : text);
  }
  const uncertain = uncertainFields(syllabus);
  lines.push("", `Source: ${syllabus.source.url}`);
  if (uncertain.length)
    lines.push(`Note: these fields were extracted with less certainty: ${uncertain.join(", ")}. Check the official syllabus before relying on them.`);
  return lines.join("\n");
}

export function schoolForModel(args: { ref: Ref; record: SchoolRecord; parent: SchoolRecord | null; kind: "subject" | "course" }): string {
  const { record: s, parent } = args;
  const title = pick(schoolTitle(s), "sv");
  const lines = [`# ${title} (${s.code}), Skolverket`];
  const facts = [
    args.kind === "subject" ? "subject" : "course",
    s.points ? `${s.points} poäng` : "",
    s.school_types?.join(", ") ?? "",
    s.valid?.from ? `valid from ${s.valid.from}${s.valid.to ? ` to ${s.valid.to}` : ""}` : "",
  ].filter(Boolean);
  lines.push(facts.join(" · "), `Reference: ${tag(refKey(args.ref))}`);
  if (s.purpose) lines.push("", "## Purpose (ämnets syfte)", s.purpose);
  if (s.description) lines.push("", "## Description", s.description);
  if (s.central_content?.length) lines.push("", "## Central content (centralt innehåll)", ...s.central_content);
  const criteria = s.grading_criteria?.length ? s.grading_criteria : parent?.grading_criteria ?? [];
  if (criteria.length) {
    lines.push("", `## Grading criteria (betygskriterier)${s.grading_criteria?.length ? "" : `, from the subject ${parent?.code}`}`);
    for (const c of criteria) lines.push(c.grade ? `### ${c.grade}\n${c.text}` : c.text);
  }
  if (s.courses?.length) lines.push("", "## Courses and levels", ...s.courses.map((c) => `- ${c.name ?? c.code} ${tag(`${args.ref.country}/${args.ref.owner}/${c.code}`)}`));
  if (s.source?.url) lines.push("", `Source: ${s.source.url} (official text, SKOLFS)`);
  return lines.join("\n");
}
