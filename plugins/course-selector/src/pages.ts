/**
 * The Course Atlas pages: home (search and the learner's courses), a university
 * course's syllabus, and a national school syllabus. Text is always inserted as text;
 * Markdown goes through the host's renderer.
 */
import {
  cycleLabel,
  gradingLabel,
  moduleLines,
  pick,
  requirementsText,
  schoolTitle,
  termLabel,
  uncertainFields,
  hasBody,
  kindLabel,
  planLabel,
  statusLabel,
  type LangMap,
  type Outcome,
} from "./atlas.ts";
import { budgetRanges, formatHours, type Hours } from "./budget.ts";
import { curriculumView, groupLabel, memberRow, type Selection } from "./curriculum.ts";
import { el, errorText, externalLink, plainButton, progressBar } from "./dom.ts";
import type { CourseView, Hit, SchoolView } from "./protocol.ts";
import type { Shell } from "./shell.ts";

export type Route = { page: "home" } | { page: "course"; ref: string; term?: string | null } | { page: "school"; ref: string };

export interface Page {
  shell: Shell;
  signal: AbortSignal;
  go: (route: Route) => void;
  ui: { query: string; scope: "all" | "university" | "school"; owner: string };
  /** Append a region to `parent` that re-renders whenever the learner's state changes. */
  live(parent: HTMLElement, build: (signal: AbortSignal) => Node | null): void;
}

const t = (shell: Shell, sv: string, en: string) => (shell.lang === "sv" ? sv : en);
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

function backButton(page: Page, back: (() => void) | null) {
  if (!back) return null;
  return plainButton("lh-ca-back", back, page.signal, `← ${t(page.shell, "Tillbaka", "Back")}`);
}

/** Load with a spinner line, an error line with retry, then render. */
function load<T>(page: Page, parent: HTMLElement, fetch: () => Promise<T>, render: (value: T) => void) {
  const status = el("p", { className: "lh-ca-muted lh-ca-loading", text: t(page.shell, "Laddar…", "Loading…") });
  parent.append(status);
  fetch().then(
    (value) => {
      if (page.signal.aborted) return;
      status.remove();
      render(value);
    },
    (error) => {
      if (page.signal.aborted) return;
      status.className = "lh-ca-error";
      status.textContent = errorText(error);
      const retry = el("div");
      status.after(retry);
      page.shell.ctx.ui.mountButton(
        retry,
        {
          label: t(page.shell, "Försök igen", "Try again"),
          variant: "outline",
          size: "sm",
          onClick: () => {
            status.remove();
            retry.remove();
            load(page, parent, fetch, render);
          },
        },
        { signal: page.signal },
      );
    },
  );
}

function markdown(page: Page, parent: HTMLElement, text: string) {
  const host = el("div", { className: "lh-ca-md" });
  parent.append(host);
  page.shell.ctx.ui.mountMarkdown(host, { text }, { signal: page.signal });
}

function section(title: string, open = true, ...children: Node[]) {
  const details = el("details", { className: "lh-ca-section" }, el("summary", { className: "lh-ca-h3", text: title }), ...children);
  details.open = open;
  return details;
}

// ── Home ────────────────────────────────────────────────────────────────────────

export function renderHome(page: Page, container: HTMLElement) {
  const { shell } = page;
  // The host's title bar already names the view.
  const head = el("div", { className: "lh-ca-head" });
  container.append(head);
  page.live(head, () => {
    const s = shell.state;
    if (!s) return el("p", { className: "lh-ca-muted", text: t(shell, "Laddar…", "Loading…") });
    const box = el("div");
    if (s.source) {
      const c = s.source.counts;
      box.append(
        el("p", {
          className: "lh-ca-muted",
          text: t(
            shell,
            `Officiella kursplaner från ${s.source.label}: ${c.courses} kurser vid ${c.institutions} ${c.institutions === 1 ? "lärosäte" : "lärosäten"}, ${c.school} skolkursplaner.`,
            `Official syllabi from ${s.source.label}: ${c.courses} courses at ${c.institutions} ${c.institutions === 1 ? "institution" : "institutions"}, ${c.school} school syllabi.`,
          ),
        }),
      );
    }
    if (s.loading) box.append(el("p", { className: "lh-ca-muted", text: t(shell, "Hämtar data…", "Loading data…") }));
    if (s.error) box.append(el("p", { className: "lh-ca-notice", text: s.error }));
    if (!s.source && !s.loading) {
      box.append(
        el("p", {
          className: "lh-ca-empty",
          text: t(
            shell,
            "Välj var datan finns: en lokal kopia av course-atlas eller ett GitHub-repo.",
            "Choose where the data comes from: a local course-atlas checkout or a GitHub repository.",
          ),
        }),
      );
      const actions = el("div");
      box.append(actions);
      shell.ctx.ui.mountButton(actions, { label: t(shell, "Öppna inställningar", "Open settings"), variant: "default", onClick: () => shell.ctx.app.openSettings() }, { signal: page.signal });
    }
    return box;
  });

  // Search
  const input = el("input", {
    className: "lh-ca-search",
    attrs: { type: "search", placeholder: t(shell, "Sök kurskod eller namn, t.ex. 1MA013 eller envariabelanalys", "Search a code or name, e.g. 1MA013 or calculus"), "aria-label": "Search" },
  });
  input.value = page.ui.query;
  const scope = el("select", { className: "lh-ca-select", attrs: { "aria-label": "Scope" } });
  for (const [value, sv, en] of [
    ["all", "Allt", "Everything"],
    ["university", "Högskolekurser", "University courses"],
    ["school", "Skolkursplaner", "School syllabi"],
  ] as const)
    scope.append(el("option", { text: t(shell, sv, en), attrs: { value } }));
  scope.value = page.ui.scope;
  const owner = el("select", { className: "lh-ca-select", attrs: { "aria-label": "Institution" } });
  owner.append(el("option", { text: t(shell, "Alla lärosäten", "All institutions"), attrs: { value: "" } }));
  for (const o of (shell.state?.owners ?? []).filter((o) => !o.national).sort((a, b) => pick(a.name, shell.lang).localeCompare(pick(b.name, shell.lang), "sv")))
    owner.append(el("option", { text: pick(o.name, shell.lang), attrs: { value: o.id } }));
  owner.value = page.ui.owner;
  container.append(el("div", { className: "lh-ca-searchbar" }, input, scope, owner));

  const results = el("div", { className: "lh-ca-results" });
  const mine = el("div");
  container.append(results, mine);

  let timer: ReturnType<typeof setTimeout> | undefined;
  let seq = 0;
  const run = () => {
    page.ui.query = input.value;
    page.ui.scope = scope.value as Page["ui"]["scope"];
    page.ui.owner = owner.value;
    const query = input.value.trim();
    results.replaceChildren();
    mine.hidden = Boolean(query);
    if (!query) return;
    const mySeq = ++seq;
    shell
      .call<Hit[]>("search", { query, scope: page.ui.scope, owner: page.ui.owner || undefined })
      .then((hits) => {
        if (mySeq !== seq || page.signal.aborted) return;
        results.replaceChildren(hitList(page, hits));
      })
      .catch((error) => {
        if (mySeq === seq && !page.signal.aborted) results.replaceChildren(el("p", { className: "lh-ca-error", text: errorText(error) }));
      });
  };
  input.addEventListener("input", () => {
    clearTimeout(timer);
    timer = setTimeout(run, 200);
  }, { signal: page.signal });
  scope.addEventListener("change", run, { signal: page.signal });
  owner.addEventListener("change", run, { signal: page.signal });
  page.signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
  run();

  page.live(mine, (signal) => myCourses({ ...page, signal }));
}

function hitList(page: Page, hits: Hit[]): HTMLElement {
  const { shell } = page;
  if (!hits.length) return el("p", { className: "lh-ca-empty", text: t(shell, "Inga träffar.", "No matches.") });
  const list = el("ul", { className: "lh-ca-list" });
  for (const h of hits) {
    const school = h.kind.startsWith("school-");
    const meta = [
      h.code,
      kindLabel(h.kind, shell.lang),
      h.discontinued && t(shell, "Nedlagd", "Discontinued"),
      pick(h.ownerName, shell.lang),
      h.credits !== undefined ? `${h.credits} ${h.creditSystem ?? "hp"}` : "",
      school ? (h.kind === "school-subject" ? t(shell, "ämne", "subject") : t(shell, "kurs/nivå", "course/level")) : cycleLabel(h.cycle, shell.lang),
      h.kind === "course" && !h.syllabi?.length ? t(shell, "ingen kursplan ännu", "no syllabus yet") : "",
    ].filter(Boolean);
    const go = () => page.go(school ? { page: "school", ref: h.ref } : { page: "course", ref: h.ref });
    list.append(
      el(
        "li",
        {},
        plainButton(
          "lh-ca-row",
          go,
          page.signal,
          el("span", { className: "lh-ca-row-title", text: pick(h.title, shell.lang) }),
          el("span", { className: "lh-ca-muted", text: meta.join(" · ") }),
        ),
      ),
    );
  }
  return list;
}

function myCourses(page: Page): HTMLElement {
  const { shell } = page;
  const box = el("div");
  const enrolments = shell.state?.progress.enrolments ?? [];
  box.append(el("h2", { className: "lh-ca-h3", text: t(shell, "Mina kurser", "My courses") }));
  if (!enrolments.length) {
    box.append(
      el("p", {
        className: "lh-ca-empty",
        text: t(
          shell,
          "Sök efter en kurs du läser och välj Lägg till i mina kurser. Lektionerna utgår då från kursplanen och du ser vilka lärandemål du har visat.",
          "Search for a course you take and choose Add to my courses. Lessons then work from its syllabus, and you see which learning outcomes you have shown.",
        ),
      }),
    );
    return box;
  }
  const list = el("ul", { className: "lh-ca-list" });
  box.append(list);
  for (const e of enrolments) {
    const row = el("li");
    list.append(row);
    const button = plainButton(
      "lh-ca-row",
      () => page.go({ page: "course", ref: e.ref, term: e.term }),
      page.signal,
      el("span", { className: "lh-ca-row-title", text: e.title }),
    );
    row.append(button);
    shell.call<CourseView>("course", { ref: e.ref, term: e.term }).then(
      (view) => {
        if (page.signal.aborted) return;
        const total = view.syllabus?.learning_outcomes?.length ?? 0;
        const marks = shell.state?.progress.outcomes[view.term ? `${view.ref}@${view.term}` : view.ref] ?? {};
        const shown = Object.values(marks).filter((m) => m.status === "demonstrated").length;
        const meta = [view.record.code, kindLabel(view.record.kind, shell.lang), view.record.discontinued && t(shell, "Nedlagd", "Discontinued"), pick(view.ownerName, shell.lang), view.term ? `${t(shell, "kursplan", "syllabus")} ${termLabel(view.term, shell.lang)}` : ""];
        button.append(el("span", { className: "lh-ca-muted", text: meta.filter(Boolean).join(" · ") }));
        if (total) {
          button.append(
            el(
              "span",
              { className: "lh-ca-progress-line" },
              progressBar(shown, total, t(shell, "Visade lärandemål", "Outcomes shown")),
              el("span", { className: "lh-ca-muted", text: t(shell, `${shown} av ${total} lärandemål visade`, `${shown} of ${total} outcomes shown`) }),
            ),
          );
        }
      },
      () => button.append(el("span", { className: "lh-ca-muted", text: e.ref })),
    );
  }
  return box;
}

// ── University course ───────────────────────────────────────────────────────────

export function renderCourse(page: Page, ref: string, term: string | null | undefined, container: HTMLElement, back: (() => void) | null) {
  const { shell } = page;
  const backButtonEl = backButton(page, back);
  if (backButtonEl) container.append(backButtonEl);
  load(page, container, () => shell.call<CourseView>("course", { ref, term: term ?? null }), (view) => courseBody(page, view, container));
}

function programmeCourses(page: Page, view: CourseView, parent: HTMLElement) {
  const { shell } = page;
  const lang = shell.lang;
  const host = el("section");
  parent.append(host);
  let region = new AbortController();
  page.signal.addEventListener("abort", () => region.abort(), { once: true });

  function render(choice: Selection, focus?: string) {
    region.abort();
    region = new AbortController();
    const { signal } = region;
    const plan = curriculumView(view.curricula ?? [], lang, choice);
    const controls = el("div", { className: "lh-ca-actions" });
    host.replaceChildren(el("h2", { className: "lh-ca-h3", text: plan.prose ? t(shell, "Utbildningsplan", "Curriculum") : t(shell, "Kurser", "Courses") }), controls);
    function select(name: string, label: string, options: Map<string, string>, value: string, change: (key: string) => Selection) {
      const field = el("select", { className: "lh-ca-select", attrs: { name } });
      for (const [key, text] of options) field.append(el("option", { text, attrs: { value: key } }));
      field.value = value;
      field.addEventListener("change", () => render(change(field.value), name), { signal });
      controls.append(el("label", { className: "lh-ca-field" }, label, field));
    }
    if (plan.tracks.size) select("track", t(shell, "Inriktning", "Track"), plan.tracks, plan.active!,
      track => ({ track, showDiscontinued: choice.showDiscontinued }));
    if (plan.selected) select("revision", t(shell, "Planversion", "Plan revision"), new Map(plan.options.map(o => [o.key, o.label])), plan.selected.key,
      revision => ({ ...choice, revision }));
    if (plan.discontinued) {
      const check = el("input", { attrs: { type: "checkbox", name: "discontinued" } });
      check.checked = !!choice.showDiscontinued;
      check.addEventListener("change", () => render({ ...choice, track: plan.active, showDiscontinued: check.checked }, check.name), { signal });
      controls.append(el("label", { className: "lh-ca-muted" }, check, t(shell, " Visa nedlagda inriktningar", " Show discontinued tracks")));
    }
    if (focus) controls.querySelector<HTMLElement>(`[name="${focus}"]`)?.focus({ preventScroll: true });
    if (plan.snapshot) host.append(el("p", { className: "lh-ca-muted", text: t(shell, "Enligt UU den ", "As listed by UU on ") + plan.snapshot }));
    if (!plan.semesters.size) {
      host.append(el("p", { className: "lh-ca-muted", text: t(shell, "Kurslista saknas", "Course list not available") }));
    }
    function original(map: LangMap) {
      if (lang === "en" && !map.en) host.append(el("span", { className: "lh-ca-chip", text: "Swedish original" }));
      markdown({ ...page, signal }, host, pick(map, lang));
    }
    if (plan.prose) original(plan.prose);
    for (const [semester, groups] of plan.semesters) {
      if (semester) host.append(el("h3", { className: "lh-ca-h3", text: t(shell, "Termin ", "Semester ") + semester }));
      for (const group of groups) {
        const label = groupLabel(group, lang);
        if (label) host.append(el("h4", { className: "lh-ca-group", text: label }));
        if (group.requirement) original(group.requirement);
        const list = el("ul", { className: "lh-ca-list" });
        for (const entry of group.entries) {
          const row = memberRow(entry, lang);
          const title = row.ref
            ? plainButton("lh-ca-link", () => page.go({ page: "course", ref: row.ref! }), signal, row.title)
            : externalLink(row.url, row.title + " ↗");
          list.append(el("li", { className: "lh-ca-member" },
            el("div", {}, title, el("div", { className: "lh-ca-muted", text: [row.code, row.credits].filter(Boolean).join(" · ") })),
            row.status && el("span", { className: "lh-ca-chip", text: row.status })));
        }
        host.append(list);
      }
    }
    if (plan.url && !plan.snapshot) host.append(externalLink(plan.url, t(shell, "Officiell plan hos UU", "Official curriculum at UU")));
  }
  render({});
}

function plannedTime(page: Page, container: HTMLElement, ref: string, term: string | null, outcomes: Outcome[] = []) {
  const { shell } = page;
  page.live(container, (signal) => {
    const progress = shell.state?.progress;
    const budget = progress?.budgets?.[ref];
    if (!budget?.hours) return null;
    const marks = progress?.outcomes[term ? ref + "@" + term : ref];
    const shown = outcomes.filter(o => marks?.[o.id]?.status === "demonstrated").length;
    const count = outcomes.length ? t(shell, ` · ${shown} av ${outcomes.length} mål`, ` · ${shown} of ${outcomes.length} outcomes`) : "";
    const planned = formatHours(budget.hours);
    const summary = el("summary", { className: "lh-ca-muted lh-ca-budget" },
      t(shell, "Planerat: ", "Planned: ") + planned + count + " ", el("span", { className: "lh-ca-link", text: t(shell, "Ändra", "Change") }));
    const group = el("div", { className: "lh-ca-actions", attrs: { role: "group", "aria-label": t(shell, "Planerad tid", "Planned time") } });
    const details = el("details", {}, summary, group);
    const error = el("span", { attrs: { role: "alert" } });
    const save = async (hours: Hours | null) => {
      const buttons = group.querySelectorAll("button");
      buttons.forEach(b => b.disabled = true);
      try {
        await shell.update("budget", { ref, hours });
        container.querySelector<HTMLElement>(hours ? ".lh-ca-budget" : "h1")?.focus();
      } catch (e) {
        error.textContent = errorText(e);
        buttons.forEach(b => b.disabled = false);
      }
    };
    for (const hours of budgetRanges(budget.estimate)) {
      const label = formatHours(hours);
      const button = plainButton("lh-ca-link", () => void save(hours), signal, label);
      button.setAttribute("aria-pressed", String(label === planned));
      group.append(button);
    }
    group.append(plainButton("lh-ca-link", () => void save(null), signal, t(shell, "Rensa", "Clear")), error);
    details.addEventListener("keydown", event => {
      if (event.key === "Escape" && details.open) {
        details.open = false;
        summary.focus();
      }
    }, { signal });
    return details;
  });
}

function courseBody(page: Page, view: CourseView, container: HTMLElement) {
  const { shell } = page;
  const lang = shell.lang;
  const s = view.syllabus;
  const title = pick(view.record.title, lang) || s?.title || view.record.code;
  const facts = [
    view.record.code,
    kindLabel(view.record.kind, lang),
    view.record.discontinued && t(shell, "Nedlagd", "Discontinued"),
    pick(view.ownerName, lang),
    s?.credits ?? view.record.credits?.value ? `${s?.credits ?? view.record.credits?.value} ${view.record.credits?.system ?? "hp"}` : "",
    cycleLabel(s?.level?.cycle ?? view.record.cycle, lang),
    s?.level?.main_fields?.map((f) => `${f.field} ${f.progression ?? ""}`.trim()).join(", ") ?? "",
    s?.grading ? gradingLabel(s.grading) : "",
  ].filter(Boolean);
  container.append(el("h1", { className: "lh-ca-h1", text: title, attrs: { tabindex: "-1" } }));
  if (view.record.kind === "course") plannedTime(page, container, view.ref, view.term, s?.learning_outcomes);
  container.append(el("p", { className: "lh-ca-muted", text: facts.join(" · ") }));

  const original = (key: string) => view.fallback.includes(key) ? " · Swedish original" : "";
  const catalogue = (key: "description" | "eligibility", heading: string) => {
    const map = view.record[key];
    const text = pick(map, lang);
    if (!text) return;
    const note = lang === "en" && !map?.en?.trim() && map?.sv ? " · Swedish original" : "";
    container.append(el("h2", { className: "lh-ca-h3", text: heading + note }));
    markdown(page, container, text);
  };
  const description = () => catalogue("description", t(shell, "Beskrivning", "Description"));
  const eligibility = () => catalogue("eligibility", t(shell, "Behörighet", "Entry requirements"));
  const url = pick(view.record.urls, lang);
  if (view.record.kind !== "course") {
    if (url) container.append(externalLink(url, t(shell, "Officiell sida", "Official page")));
    programmeCourses(page, view, container);
    description();
    eligibility();
    return;
  }
  if (view.partOf?.length) {
    // The first few programmes; the rest behind a toggle so a course in many programmes
    // doesn't push its own content down.
    const all = view.partOf, shownByDefault = 3;
    const parents = el("p", { className: "lh-ca-muted" });
    const render = (open: boolean) => {
      parents.replaceChildren(t(shell, "Ingår i ", "Part of "));
      const shown = open ? all : all.slice(0, shownByDefault);
      for (const [i, parent] of shown.entries()) {
        if (i) parents.append(", ");
        parents.append(plainButton("lh-ca-link", () => page.go({ page: "course", ref: parent.ref }), page.signal, pick(parent.title, lang)));
      }
      if (all.length > shownByDefault) {
        parents.append(" ");
        parents.append(open
          ? plainButton("lh-ca-link", () => render(false), page.signal, t(shell, "Visa färre", "Show fewer"))
          : plainButton("lh-ca-link", () => render(true), page.signal, t(shell, `+${all.length - shownByDefault} till`, `+${all.length - shownByDefault} more`)));
      }
    };
    render(false);
    container.append(parents);
  }
  const plan = view.plans.find(p => p.key === view.term);
  const current = view.plans.find(p => p.status === "Current");
  // Version picker and actions, re-rendered when the learner registers or changes version.
  const bar = el("div", { className: "lh-ca-actions" });
  container.append(bar);
  if (view.terms.length) {
    const select = el("select", { className: "lh-ca-select", attrs: { "aria-label": t(shell, "Kursplanens version", "Syllabus version") } });
    for (const p of view.plans) {
      const unavailable = p.available ? "" : t(shell, " (text saknas)", " (text unavailable)");
      select.append(el("option", { text: planLabel(p.key, lang) + " · " + statusLabel(p.status, lang) + unavailable, attrs: { value: p.key } }));
    }
    select.value = view.term ?? "";
    select.addEventListener("change", () => page.go({ page: "course", ref: view.ref, term: select.value }), { signal: page.signal });
    bar.append(select);
    if (plan?.status === "Upcoming") bar.append(el("span", { className: "lh-ca-muted", text: t(shell, "Från ", "From ") + planLabel(plan.key, lang) }));
  }
  const subject = (focus?: Outcome) => ({
    ref: view.ref,
    term: view.term,
    code: view.record.code,
    title,
    school: false,
    ...(focus ? { focus } : {}),
  });
  page.live(bar, (signal) => {
    const box = el("span", { className: "lh-ca-actions" });
    const enrolled = shell.state?.progress.enrolments.find((e) => e.ref === view.ref);
    if (plan?.status === "Older" && current) {
      const from = planLabel(current.key, lang);
      box.append(el("span", { className: "lh-ca-muted", text: t(shell, `En nyare kursplan gäller från ${from}.`, `A newer course plan applies from ${from}.`) }));
      if (enrolled?.term === view.term)
        shell.ctx.ui.mountButton(box, { label: t(shell, "Byt?", "Switch?"), variant: "outline", onClick: async () => {
          await shell.update("enrol", { ref: view.ref, term: current.key });
          page.go({ page: "course", ref: view.ref, term: current.key });
        } }, { signal });
    }
    shell.ctx.ui.mountButton(box, { label: t(shell, "Studera", "Study"), variant: "default", onClick: () => shell.startLearning(subject(), "teaching", page.signal) }, { signal });
    shell.ctx.ui.mountButton(box, { label: t(shell, "Öva", "Practise"), variant: "outline", onClick: () => shell.startLearning(subject(), "practice", page.signal) }, { signal });
    if (enrolled && enrolled.term === view.term)
      shell.ctx.ui.mountButton(box, { label: t(shell, "Ta bort från mina kurser", "Remove from my courses"), variant: "ghost", onClick: async () => void (await shell.update("unenrol", { ref: view.ref })) }, { signal });
    else if (enrolled || !view.record.discontinued)
      shell.ctx.ui.mountButton(
        box,
        {
          label: enrolled ? t(shell, "Följ den här versionen", "Follow this version") : t(shell, "Lägg till i mina kurser", "Add to my courses"),
          variant: "outline",
          onClick: async () => void (await shell.update("enrol", { ref: view.ref, term: view.term })),
        },
        { signal },
      );
    return box;
  });

  description();
  if (!s) {
    container.append(el("p", { className: "lh-ca-notice", text: t(shell, "Kursplanens text saknas.", "The text of this course plan is unavailable.") }));
    eligibility();
    if (url) container.append(externalLink(url, t(shell, "Kurssidan", "Course page")));
    return;
  }
  if (view.untranslated && !hasBody(s))
    container.append(el("p", { className: "lh-ca-notice", text: t(shell, "Originaltexten saknas. Se den officiella kursplanen.", "The original text is unavailable. See the official syllabus.") }));

  const uncertain = uncertainFields(s).map((f) => (lang === "sv" ? (FIELD_SV[f] ?? f) : f));
  if (uncertain.length && hasBody(s))
    container.append(
      el("p", {
        className: "lh-ca-notice",
        text: t(
          shell,
          `Några uppgifter är osäkert tolkade (${uncertain.join(", ")}). Kontrollera mot den officiella kursplanen.`,
          `Some fields were read with less certainty (${uncertain.join(", ")}). Check them against the official syllabus.`,
        ),
      }),
    );

  // Learning outcomes with the learner's progress.
  const outcomes = s.learning_outcomes ?? [];
  if (!outcomes.length && s.sections?.learning_outcomes) {
    container.append(el("h2", { className: "lh-ca-h3", text: t(shell, "Lärandemål", "Learning outcomes") + original("learning_outcomes") }));
    container.append(el("p", { className: "lh-ca-muted", text: t(shell, "Originaltext. Målen följs inte upp individuellt.", "Original text. These outcomes are not tracked individually.") }));
    markdown(page, container, s.sections.learning_outcomes);
  }
  if (outcomes.length) {
    const key = view.term ? `${view.ref}@${view.term}` : view.ref;
    const host = el("div");
    container.append(host);
    page.live(host, (signal) => {
      const marks = shell.state?.progress.outcomes[key] ?? {};
      const shown = outcomes.filter((o) => marks[o.id]?.status === "demonstrated").length;
      const box = el("div");
      box.append(
        el("h2", { className: "lh-ca-h3", text: t(shell, `Lärandemål · ${shown} av ${outcomes.length} visade`, `Learning outcomes · ${shown} of ${outcomes.length} shown`) + original("learning_outcomes") }),
        progressBar(shown, outcomes.length, t(shell, "Visade lärandemål", "Outcomes shown")),
      );
      const list = el("ul", { className: "lh-ca-outcomes" });
      box.append(list);
      for (const o of outcomes) {
        const mark = marks[o.id];
        const state = mark?.status === "demonstrated" ? "shown" : mark?.status === "needs_work" ? "work" : "open";
        const label =
          state === "shown" ? t(shell, "Visat", "Shown") : state === "work" ? t(shell, "Behöver övas", "Needs work") : "";
        const actions = el("span", { className: "lh-ca-outcome-actions" });
        const item = el(
          "li",
          { className: `lh-ca-outcome lh-ca-outcome-${state}` },
          el("span", { className: "lh-ca-outcome-id", text: o.id }),
          el("span", { className: "lh-ca-outcome-text", text: o.text }, label ? el("span", { className: `lh-ca-chip lh-ca-chip-${state}`, text: label }) : null),
          actions,
        );
        list.append(item);
        shell.ctx.ui.mountButton(actions, { label: t(shell, "Studera", "Study"), variant: "link", size: "xs", onClick: () => shell.startLearning(subject(o), "teaching", page.signal) }, { signal });
        shell.ctx.ui.mountButton(
          actions,
          {
            label: state === "shown" ? t(shell, "Ångra", "Undo") : t(shell, "Jag kan det", "I know this"),
            variant: "link",
            size: "xs",
            onClick: async () =>
              void (await shell.update("mark", { ref: view.ref, term: view.term, id: o.id, status: state === "shown" ? null : "demonstrated" })),
          },
          { signal },
        );
      }
      return box;
    });
  }

  const modules = moduleLines(s.modules);
  if (modules.length) {
    const body = el("div");
    container.append(section(t(shell, "Examination", "Examination") + original("modules"), true, body));
    markdown(page, body, modules.join("\n"));
  }
  if (!s.prerequisites?.text) eligibility();
  if (s.prerequisites?.text) {
    const body = el("div");
    container.append(section(t(shell, "Behörighet", "Entry requirements") + original("entry_requirements"), true, body));
    const structured = requirementsText(s.prerequisites.requirements);
    if (structured.length) markdown(page, body, structured.join("\n"));
    body.append(el("p", { className: "lh-ca-muted", text: s.prerequisites.text }));
  }
  for (const [key, sv, en] of [
    ["content", "Innehåll", "Content"],
    ["assessment", "Examinationsformer", "Examination details"],
    ["instruction", "Undervisning", "Teaching"],
    ["other_directives", "Övriga föreskrifter", "Other directives"],
    ["reading_list", "Litteratur", "Reading list"],
    ["transitional", "Övergångsbestämmelser", "Transitional provisions"],
  ] as const) {
    const text = s.sections?.[key];
    if (!text) continue;
    const body = el("div");
    container.append(section(t(shell, sv, en) + original(key), key === "content", body));
    markdown(page, body, text);
  }
  container.append(
    el(
      "p",
      { className: "lh-ca-muted lh-ca-source" },
      externalLink(s.source.url, t(shell, "Officiell kursplan", "Official syllabus")),
      view.originalUrl && view.originalUrl !== s.source.url ? externalLink(view.originalUrl, " · Swedish original") : null,
      s.decision?.on ? ` · ${t(shell, "fastställd", "decided")} ${s.decision.on}` : "",
    ),
  );
}

// ── School syllabus ─────────────────────────────────────────────────────────────

export function renderSchool(page: Page, ref: string, container: HTMLElement, back: (() => void) | null) {
  const { shell } = page;
  const backButtonEl = backButton(page, back);
  if (backButtonEl) container.append(backButtonEl);
  load(page, container, () => shell.call<SchoolView>("school", { ref }), (view) => schoolBody(page, view, container));
}

function schoolBody(page: Page, view: SchoolView, container: HTMLElement) {
  const { shell } = page;
  const s = view.record;
  const title = pick(schoolTitle(s), "sv");
  const facts = [
    s.code,
    "Skolverket",
    view.kind === "subject" ? t(shell, "ämne", "subject") : t(shell, "kurs", "course"),
    s.points ? `${s.points} poäng` : "",
    s.school_types?.join(", ") ?? "",
    s.valid?.from ? `${t(shell, "gäller från", "valid from")} ${s.valid.from}${s.valid.to ? ` ${t(shell, "till", "to")} ${s.valid.to}` : ""}` : "",
  ].filter(Boolean);
  container.append(el("h1", { className: "lh-ca-h1", text: title, attrs: { tabindex: "-1" } }));
  plannedTime(page, container, view.ref, null);
  container.append(el("p", { className: "lh-ca-muted", text: facts.join(" · ") }));
  const subject = { ref: view.ref, term: null, code: s.code, title, school: true };
  const bar = el("div", { className: "lh-ca-actions" });
  container.append(bar);
  shell.ctx.ui.mountButton(bar, { label: t(shell, "Studera", "Study"), variant: "default", onClick: () => shell.startLearning(subject, "teaching", page.signal) }, { signal: page.signal });
  shell.ctx.ui.mountButton(bar, { label: t(shell, "Öva", "Practise"), variant: "outline", onClick: () => shell.startLearning(subject, "practice", page.signal) }, { signal: page.signal });

  if (s.purpose) {
    const body = el("div");
    container.append(section(t(shell, "Ämnets syfte", "Purpose"), false, body));
    markdown(page, body, s.purpose);
  }
  if (s.description) markdown(page, container, s.description);
  if (s.central_content?.length) {
    const body = el("div");
    container.append(section(t(shell, "Centralt innehåll", "Central content"), true, body));
    markdown(page, body, s.central_content.join("\n\n"));
  }
  const criteria = s.grading_criteria?.length ? s.grading_criteria : view.parent?.grading_criteria ?? [];
  if (criteria.length) {
    const body = el("div");
    const from = s.grading_criteria?.length || !view.parent ? "" : ` (${t(shell, "från ämnet", "from the subject")} ${view.parent.code})`;
    container.append(section(`${t(shell, "Betygskriterier", "Grading criteria")}${from}`, true, body));
    markdown(page, body, criteria.map((c) => c.text).join("\n\n"));
  }
  if (s.courses?.length) {
    container.append(el("h2", { className: "lh-ca-h3", text: t(shell, "Kurser och nivåer", "Courses and levels") }));
    const list = el("ul", { className: "lh-ca-list" });
    container.append(list);
    const [country, owner] = view.ref.split("/");
    for (const c of s.courses)
      list.append(
        el(
          "li",
          {},
          plainButton(
            "lh-ca-row",
            () => page.go({ page: "school", ref: `${country}/${owner}/${c.code}` }),
            page.signal,
            el("span", { className: "lh-ca-row-title", text: c.name ?? c.code }),
            el("span", { className: "lh-ca-muted", text: [c.code, c.points ? `${c.points} poäng` : ""].filter(Boolean).join(" · ") }),
          ),
        ),
      );
  }
  if (s.source?.url) container.append(el("p", { className: "lh-ca-muted lh-ca-source" }, externalLink(s.source.url, t(shell, "Källa: Skolverket", "Source: Skolverket"))));
}
