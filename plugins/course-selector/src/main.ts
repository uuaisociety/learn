/**
 * Course Atlas plugin frontend: a view to search syllabi and follow the learner's
 * courses, a button over lessons that shows the lesson's syllabus, and settings.
 */
import type { PluginFrontendContext } from "learnharness-plugin-api";
import { parseRef } from "./atlas.ts";
import { el, errorText, formatDate, icon, ICON_PATHS } from "./dom.ts";
import { renderCourse, renderHome, renderSchool, type Page, type Route } from "./pages.ts";
import type { State } from "./protocol.ts";
import { Shell } from "./shell.ts";

const VIEW = "atlas";
const MAP = icon(ICON_PATHS.map);
const SYLLABUS = icon(ICON_PATHS.syllabus);
const REFRESH = icon(ICON_PATHS.refresh);

export function activate(ctx: PluginFrontendContext) {
  const shell = new Shell(ctx);
  void shell.refreshState().catch(() => {});

  let route: Route = { page: "home" };
  const history: Route[] = [];
  const ui: Page["ui"] = { query: "", scope: "all", owner: "" };
  let rerender: (() => void) | null = null;

  function pageContext(signal: AbortSignal, go: (route: Route) => void): Page {
    const lives: (() => void)[] = [];
    shell.onChange(() => {
      for (const run of lives) run();
    }, signal);
    return {
      shell,
      signal,
      go,
      ui,
      live(parent, build) {
        if (signal.aborted) return;
        let current: Node = document.createComment("");
        let scope: AbortController | null = null;
        parent.append(current);
        const run = () => {
          scope?.abort();
          scope = new AbortController();
          const next = build(AbortSignal.any([signal, scope.signal])) ?? document.createComment("");
          current.parentNode?.replaceChild(next, current);
          current = next;
        };
        run();
        lives.push(run);
      },
    };
  }

  function renderRoute(page: Page, target: Route, container: HTMLElement, back: (() => void) | null) {
    switch (target.page) {
      case "home":
        return renderHome(page, container);
      case "course":
        return renderCourse(page, target.ref, target.term, container, back ?? (() => page.go({ page: "home" })));
      case "school":
        return renderSchool(page, target.ref, container, back ?? (() => page.go({ page: "home" })));
    }
  }

  ctx.registerView({
    id: VIEW,
    name: "Course selector",
    mount(container, viewSignal) {
      const root = el("div", { className: "lh-ca" });
      container.append(root);
      let pageScope: AbortController | null = null;
      const show = () => {
        pageScope?.abort();
        pageScope = new AbortController();
        const signal = AbortSignal.any([viewSignal, pageScope.signal]);
        root.replaceChildren();
        renderRoute(pageContext(signal, navigate), route, root, history.length ? goBack : null);
      };
      const navigate = (next: Route) => {
        if (JSON.stringify(next) === JSON.stringify(route)) return;
        // Changing the syllabus version of the same course is not a step to go back through.
        const sameCourse = next.page === "course" && route.page === "course" && next.ref === route.ref;
        if (!sameCourse) {
          history.push(route);
          if (history.length > 50) history.shift();
        }
        route = next;
        show();
        (root.closest("[data-plugin-view-scroll]") ?? container.parentElement)?.scrollTo?.({ top: 0 });
      };
      const goBack = () => {
        const previous = history.pop();
        if (!previous) return;
        route = previous;
        show();
      };
      rerender = show;
      show();
      return () => {
        pageScope?.abort();
        if (rerender === show) rerender = null;
      };
    },
  });

  ctx.registerAction({ id: "open-atlas", name: "Course selector", icon: MAP, run: () => ctx.app.openView(VIEW) });
  ctx.placeAction({ id: "atlas-sidebar", actionId: "open-atlas", location: "sidebar" });

  ctx.registerAction({
    id: "refresh-data",
    name: "Check for new data",
    icon: REFRESH,
    run: async () => {
      await shell.update("refresh");
      rerender?.();
    },
  });
  ctx.placeAction({ id: "atlas-refresh", actionId: "refresh-data", location: "top-bar", views: [VIEW] });

  // Over a lesson: the syllabus the lesson is about.
  ctx.registerAction({
    id: "lesson-syllabus",
    name: "Course syllabus",
    icon: SYLLABUS,
    disabled: (context) => context.surface === "session" && !shell.subjectForSession(context.sessionId),
    run(context) {
      if (context.surface !== "session") return ctx.app.openView(VIEW);
      const linked = shell.subjectForSession(context.sessionId);
      const r = linked && parseRef(linked.ref);
      if (!linked || !r) return;
      const school = shell.state?.owners.find((o) => o.id === `${r.country}/${r.owner}`)?.national === true;
      const scope = new AbortController();
      const content = (container: HTMLElement, signal: AbortSignal) => {
        const both = AbortSignal.any([signal, scope.signal]);
        const root = el("div", { className: "lh-ca lh-ca-surface" });
        container.append(root);
        const page = pageContext(both, (next) => {
          surface.dispose();
          history.push(route);
          route = next;
          rerender?.();
          ctx.app.openView(VIEW);
        });
        if (school) renderSchool(page, linked.ref, root, null);
        else renderCourse(page, linked.ref, linked.term, root, null);
      };
      const surface = ctx.ui.openSurface({ title: linked.title, content, onClose: () => scope.abort() }, { signal: ctx.signal });
    },
  });
  ctx.placeAction({ id: "lesson-syllabus-top-bar", actionId: "lesson-syllabus", location: "top-bar", sessions: ["teaching", "practice"] });

  // Settings: where the data comes from, syllabus language, and lesson tools.
  ctx.registerSettings((container, signal) => {
    const rowsHost = el("div");
    const status = el("p", { className: "lh-ca-muted", text: "Loading…" });
    const actions = el("div", { className: "lh-ca-settings-actions" });
    container.append(el("div", { className: "lh-ca-settings" }, rowsHost, status, actions));
    let handle: { update(props: ReturnType<typeof rows>): void } | null = null;
    let settings: State["settings"] | null = null;

    const describe = (state: State) => {
      if (state.loading) return "Loading data…";
      if (state.source)
        return `Using ${state.source.label}, updated ${formatDate(state.source.updatedAt)}: ${state.source.counts.courses} courses, ${state.source.counts.programmes} programmes, ${state.source.counts.school} school syllabi.${state.error ? ` ${state.error}` : ""}`;
      return state.error ?? "No data source yet.";
    };
    const save = async (patch: Partial<State["settings"]>) => {
      const state = await shell.update("saveSettings", patch);
      settings = state.settings;
      handle?.update(rows());
    };
    const rows = () => {
      const s = settings!;
      return {
        rows: [
          {
            key: "source",
            type: "dropdown" as const,
            label: "Data source",
            description:
              "The course-atlas repository on GitHub (downloaded once, then checked for new commits daily), or a local checkout for developing the data.",
            value: s.source,
            options: [
              { value: "github", label: "GitHub repository" },
              { value: "folder", label: "Folder on this computer" },
            ],
            onChange: (source: string) => save({ source: source as State["settings"]["source"] }),
          },
          ...(s.source === "folder"
            ? [
                {
                  key: "folder",
                  type: "text" as const,
                  label: "course-atlas folder",
                  description: "Absolute path of the checkout: the folder that contains data/.",
                  value: s.folder,
                  validate: (value: string) => (value.trim() && !/^(\/|[A-Za-z]:[\\/])/.test(value.trim()) ? "Use an absolute path." : undefined),
                  onChange: (folder: string) => save({ folder }),
                },
              ]
            : [
                {
                  key: "repo",
                  type: "text" as const,
                  label: "GitHub repository",
                  description: "owner/name of the course-atlas repository (default All-Light/course-atlas), or a fork of it.",
                  value: s.repo,
                  validate: (value: string) => (value.trim() && !/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(value.trim()) ? "Write it as owner/name." : undefined),
                  onChange: (repo: string) => save({ repo }),
                },
                {
                  key: "ref",
                  type: "text" as const,
                  label: "Branch or tag",
                  value: s.ref,
                  validate: (value: string) => (/^[A-Za-z0-9._/-]{1,100}$/.test(value.trim()) ? undefined : "Not a branch or tag name."),
                  onChange: (ref: string) => save({ ref }),
                },
              ]),
          {
            key: "lang",
            type: "dropdown" as const,
            label: "Language",
            description:
              "Language of the Course selector pages and of the messages that start lessons, and which syllabus to show when one exists in both Swedish and English.",
            value: s.lang,
            options: [
              { value: "en", label: "English" },
              { value: "sv", label: "Svenska" },
            ],
            onChange: (lang: string) => save({ lang: lang as State["settings"]["lang"] }),
          },
          {
            key: "agentTools",
            type: "toggle" as const,
            label: "Teach from syllabi",
            description:
              "Give lessons and practice sessions tools to read syllabi and record which learning outcomes you have shown, and tell them which courses you take. Turn off to keep the Course selector out of your sessions.",
            value: s.agentTools,
            onChange: (agentTools: boolean) => save({ agentTools }),
          },
        ],
      };
    };

    shell.refreshState().then(
      (state) => {
        if (signal.aborted) return;
        settings = state.settings;
        status.textContent = describe(state);
        handle = ctx.ui.mountSettingsRows(rowsHost, rows(), { signal });
        shell.onChange(() => {
          if (shell.state) status.textContent = describe(shell.state);
        }, signal);
        const update = ctx.ui.mountButton(
          actions,
          {
            label: "Check for new data",
            variant: "outline",
            size: "sm",
            onClick: async () => {
              update.update({ disabled: true });
              try {
                await shell.update("refresh");
              } finally {
                update.update({ disabled: false });
              }
            },
          },
          { signal },
        );
      },
      (error) => {
        if (!signal.aborted) status.textContent = `Could not load settings: ${errorText(error)}`;
      },
    );
  });
}
