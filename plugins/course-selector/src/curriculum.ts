/** The selector reads only the display fields of UU's curriculum records. */
import { pick, planLabel, termLabel, termOf, termSortKey, versionKey, type LangMap } from "./atlas.ts";

const statuses = {
  compulsory: ["Compulsory", "Obligatorisk"],
  elective: ["Elective", "Valbar"],
  conditionally_compulsory: ["Conditionally compulsory", "Villkorligt obligatorisk"],
  recommended: ["Recommended", "Rekommenderad"],
} as const;

export interface Member {
  code: string;
  title: LangMap;
  credits?: { value: number; system: "hp" | "weeks" | "fup" };
  status: keyof typeof statuses | "unspecified";
  ref?: string;
}
export interface Group {
  semester?: number;
  period?: string;
  heading?: LangMap;
  requirement?: LangMap;
  track?: string;
  entries: Member[];
}
export interface Curriculum {
  source: { type?: "studieplan" | "utbildningsplan" | "catalogue"; url: string };
  english_source?: { url: string };
  snapshot?: string;
  valid_from?: string;
  variant?: number;
  track?: { code: string; name: LangMap; discontinued?: boolean };
  text?: LangMap;
  entries?: Member[];
  groups?: Group[];
}

export function memberRow(entry: Member, lang: string) {
  const { code, credits, ref, status } = entry;
  const unit = credits?.system === "weeks" && lang === "sv" ? "veckor" : credits?.system;
  return {
    code, ref, title: pick(entry.title, lang),
    credits: credits && `${credits.value} ${unit}`,
    status: status === "unspecified" ? undefined : statuses[status][lang === "sv" ? 1 : 0],
    url: `https://www.uu.se/utbildning/kurs?query=${encodeURIComponent(code)}`,
  };
}

function revisions(docs: Curriculum[], today: Date) {
  const now = termSortKey(termOf(today));
  const term = (r: Curriculum) => termSortKey(r.valid_from ?? "");
  const sorted = [...docs].sort((a, b) => term(b) - term(a) || (b.variant ?? 1) - (a.variant ?? 1));
  const current = sorted.find(r => term(r) <= now);
  const upcoming = sorted.filter(r => term(r) > now).sort((a, b) => term(a) - term(b));
  return [...(current ? [current] : []), ...upcoming, ...sorted.filter(r => r !== current && term(r) <= now)];
}

/** Unique members of the effective plan of each active track or latest package. */
export function currentMembers(docs: Curriculum[], today: Date) {
  const refs = new Set<string>();
  for (const code of new Set(docs.map(r => r.track?.code))) {
    const plan = revisions(docs.filter(r => r.track?.code === code), today)[0];
    if (!plan || plan.track?.discontinued || (plan.valid_from && termSortKey(plan.valid_from) > termSortKey(termOf(today)))) continue;
    for (const group of plan.groups ?? [plan]) {
      for (const entry of group.entries ?? []) if (entry.ref) refs.add(entry.ref);
    }
  }
  return refs;
}

export interface Selection {
  track?: string;
  revision?: string;
  showDiscontinued?: boolean;
}

// Some outlines (TKT2Y) supply explicit specialisation headings inside one
// document. Use the heading verbatim. Unmarked groups belong to every track.
function groupTrack(group: Group) {
  return group.track ?? (/^Inriktning\s/.test(group.heading?.sv ?? "") ? group.heading!.sv : undefined);
}

export function curriculumView(docs: Curriculum[], lang: string, choice: Selection = {}, today = new Date()) {
  const sv = lang === "sv";
  const tracks = new Map<string, string>();
  let discontinued = false;
  const codes = new Set(docs.map(d => d.track?.code));
  for (const code of codes) {
    if (!code) continue;
    const track = revisions(docs.filter(d => d.track?.code === code), today)[0]!.track!;
    if (track.discontinued) {
      discontinued = true;
      if (!choice.showDiscontinued) continue;
    }
    tracks.set(code, pick(track.name, lang) + (track.discontinued ? sv ? " · Nedlagd" : " · Discontinued" : ""));
  }
  if (tracks.size && codes.has(undefined)) tracks.set("", sv ? "Utan inriktning" : "General plan");
  const track = choice.track !== undefined && tracks.has(choice.track) ? choice.track : tracks.keys().next().value;
  const plans = revisions(docs.filter(d => d.track?.code === (track || undefined)), today);
  const options = plans.filter(d => d.valid_from).map(d => {
    const key = versionKey(d.valid_from!, d.variant);
    return { key, label: sv ? "Plan för " + termLabel(key, lang) : "Plan for " + planLabel(key, lang) };
  });
  const selected = options.find(o => o.key === choice.revision) ?? options[0];
  const plan = plans.find(d => d.valid_from && versionKey(d.valid_from, d.variant) === selected?.key) ?? plans[0];
  const groups = plan?.groups ?? (plan?.entries ? [{ entries: plan.entries }] : []);
  if (!tracks.size) {
    for (const group of groups) {
      const code = groupTrack(group);
      if (code) tracks.set(code, group.track ?? pick(group.heading, lang));
    }
  }
  const active = choice.track !== undefined && tracks.has(choice.track) ? choice.track : tracks.keys().next().value;
  const semesters = new Map<number | undefined, Group[]>();
  for (const group of groups) {
    const code = groupTrack(group);
    if (code && active !== code) continue;
    const list = semesters.get(group.semester) ?? [];
    list.push(group);
    semesters.set(group.semester, list);
  }
  const snapshot = plan?.snapshot && new Date(plan.snapshot).toLocaleDateString(sv ? "sv-SE" : "en-GB",
    { timeZone: "UTC", day: "numeric", month: "long", year: "numeric" });
  return {
    tracks, discontinued, active, options, selected, semesters, snapshot,
    prose: !groups.length ? plan?.text : undefined,
    url: !sv && plan?.english_source && (groups.length || plan.text?.en) ? plan.english_source.url : plan?.source.url,
  };
}

export function groupLabel(group: Group, lang: string) {
  const period = group.period && "Period " + group.period.replace(/^Period /, "");
  const heading = pick(group.heading, lang);
  const duplicate = /^(Termin|Semester) \d+$/.test(heading) || heading === period;
  return [period, !duplicate && heading].filter(Boolean).join(" · ");
}
