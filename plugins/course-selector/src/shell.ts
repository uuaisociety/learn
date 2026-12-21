/**
 * Frontend state shared by the Course Atlas view, the in-lesson syllabus surface and
 * the settings page: backend calls, the learner's state, and starting lessons.
 */
import type { PluginFrontendContext } from "learnharness-plugin-api";
import { tag, termLabel, type Outcome } from "./atlas.ts";
import { el, errorText } from "./dom.ts";
import { CHANGED_TOPIC, type State } from "./protocol.ts";

type SessionKind = "teaching" | "practice";
/** `app.startSession` exists in LearnHarness builds that let plugins open a lesson.
 * Without it the learner pastes the opening message on the home page. */
type StartSession = (request: { kind: SessionKind; message: string }) => Promise<{ sessionId: string }>;
const MODEL_ERRORS = new Set(["models_not_configured", "provider_key_missing", "model_unavailable"]);

/** What a lesson is about. */
export interface Subject {
  ref: string; // without term
  term: string | null;
  code: string;
  title: string;
  school: boolean;
  focus?: Outcome;
}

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

export class Shell {
  private stateValue: State | null = null;
  private listeners = new Set<() => void>();
  readonly startSession: StartSession | null;

  constructor(readonly ctx: PluginFrontendContext) {
    const app = ctx.app as PluginFrontendContext["app"] & { startSession?: StartSession };
    this.startSession = typeof app.startSession === "function" ? app.startSession.bind(app) : null;
    ctx.onNotification((event) => {
      if (event.topic === CHANGED_TOPIC) void this.refreshState().catch(() => {});
    });
    ctx.onResync(() => void this.refreshState().catch(() => {}));
  }

  call<T>(operation: string, input?: unknown): Promise<T> {
    return this.ctx.call<T>(operation, input);
  }

  get state() {
    return this.stateValue;
  }
  get lang() {
    return this.stateValue?.settings.lang ?? "en";
  }

  onChange(listener: () => void, signal: AbortSignal): void {
    this.listeners.add(listener);
    signal.addEventListener("abort", () => this.listeners.delete(listener), { once: true });
  }
  private publish(state: State) {
    this.stateValue = state;
    for (const listener of [...this.listeners]) listener();
    this.ctx.refreshActions();
  }

  async refreshState(): Promise<State> {
    const state = await this.call<State>("state");
    this.publish(state);
    return state;
  }
  /** Run a backend operation that answers with the new state. */
  async update(operation: string, input?: unknown): Promise<State> {
    const state = await this.call<State>(operation, input);
    this.publish(state);
    return state;
  }

  /** The syllabus a LearnHarness session is about, if it is linked to one. */
  subjectForSession(sessionId: string) {
    return this.stateValue?.progress.sessions[sessionId] ?? null;
  }

  /**
   * Open the dialog that starts a lesson or practice session on a syllabus. The learner
   * can edit the opening message. With `app.startSession` the session opens directly;
   * otherwise the message is copied for pasting on the home page.
   */
  startLearning(subject: Subject, kind: SessionKind, signal: AbortSignal) {
    const { ctx } = this;
    const sv = this.lang === "sv";
    const label = kind === "teaching" ? (sv ? "lektion" : "lesson") : sv ? "övningspass" : "practice session";
    const heading = el("h3", {
      className: "lh-ca-dialog-title",
      text: kind === "teaching" ? `${sv ? "Studera" : "Study"} ${subject.title}` : `${sv ? "Öva" : "Practise"} ${subject.title}`,
    });
    const hint = el("p", {
      className: "lh-ca-muted",
      text: this.startSession
        ? sv
          ? `Det här öppnar en ny ${label}. Läraren läser kursplanen och utgår från den. Ändra gärna ditt första meddelande.`
          : `This opens a new ${label}. The tutor reads the syllabus and works from it. Edit your opening message as you like.`
        : sv
          ? "Kopiera meddelandet och klistra in det på startsidan. Läraren hittar kursplanen via taggen."
          : "Copy this message, then paste it on the home page. The tutor finds the syllabus from its tag.",
    });
    const textarea = el("textarea", { className: "lh-ca-opening", attrs: { rows: "6", "aria-label": "Opening message" } });
    textarea.value = openingMessage(subject, kind, this.lang);
    const failure = el("p", { className: "lh-ca-error", attrs: { role: "alert" } });
    const actions = el("div", { className: "lh-ca-dialog-actions" });
    const body = el("div", { className: "lh-ca-dialog" }, heading, hint, textarea, failure, actions);
    const dialog = ctx.ui.openDialog({ title: heading.textContent ?? "Start", content: body }, { signal });
    const close = () => dialog.dispose();
    ctx.ui.mountButton(actions, { label: sv ? "Avbryt" : "Cancel", variant: "ghost", onClick: close }, { signal });
    const go = ctx.ui.mountButton(
      actions,
      {
        label: this.startSession ? (sv ? "Starta" : `Start ${label}`) : sv ? "Kopiera och gå till start" : "Copy and go to home",
        variant: "default",
        onClick: async () => {
          failure.textContent = "";
          const message = textarea.value.trim();
          if (!message) {
            failure.textContent = sv ? "Skriv ett första meddelande." : "Write an opening message first.";
            return;
          }
          go.update({ disabled: true });
          try {
            if (this.startSession) {
              const { sessionId } = await this.startSession({ kind, message });
              close();
              await this.update("linkSession", { sessionId, ref: subject.ref, term: subject.term, title: subject.title });
            } else {
              await navigator.clipboard.writeText(message);
              close();
              ctx.app.openHome();
            }
          } catch (error) {
            const code = (error as { code?: string }).code;
            failure.textContent = errorText(error) + (code && MODEL_ERRORS.has(code) ? (sv ? " Ditt meddelande finns kvar." : " Your message is kept here.") : "");
            go.update({ disabled: false });
          }
        },
      },
      { signal },
    );
    textarea.setAttribute("data-plugin-initial-focus", "");
  }
}
