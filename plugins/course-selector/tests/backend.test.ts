import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { PluginBackendContext } from "learnharness-plugin-api";
import { activate } from "../src/backend.ts";
import type { CourseView, Hit, SchoolView, State } from "../src/protocol.ts";

import { FIXTURE, repoZip, withFetch } from "./helpers.ts";

type Tool = {
  name: string;
  execute: (id: string, params: unknown, signal?: AbortSignal) => Promise<{ content: { text: string }[]; details: Record<string, unknown> }>;
};

/** `settings: null` is a fresh install (no settings saved yet). */
function harness(settings: Record<string, unknown> | null = { source: "folder", folder: FIXTURE }) {
  const dataDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "lh-atlas-backend-"));
  if (settings) fs.writeFileSync(path.join(dataDirectory, "settings.json"), JSON.stringify(settings));
  const handlers = new Map<string, (input: unknown) => unknown>();
  const emitted: string[] = [];
  const instructions: { agents: string[]; text: string }[] = [];
  const toolSets: { create: (c: { chatId: string; agent: string }) => Tool[] }[] = [];
  const controller = new AbortController();
  const ctx = {
    dataDirectory,
    signal: controller.signal,
    handle: (name: string, fn: (input: unknown) => unknown) => (handlers.set(name, fn), () => handlers.delete(name)),
    events: { emit: (topic: string) => emitted.push(topic), on: () => () => {} },
    learning: { listSessions: () => [{ id: "chat-1", title: "Envariabelanalys", kind: "teach", updatedAt: "2026-12-10T10:00:00Z" }] },
    registerInstructions: (c: { agents: string[]; text: string }) => {
      instructions.push(c);
      return () => instructions.splice(instructions.indexOf(c), 1);
    },
    registerTools: (t: { create: (c: { chatId: string; agent: string }) => Tool[] }) => {
      toolSets.push(t);
      return () => toolSets.splice(toolSets.indexOf(t), 1);
    },
    cleanup: () => {},
  } as unknown as PluginBackendContext;
  activate(ctx);
  const call = async <T>(name: string, input?: unknown) => (await handlers.get(name)!(input)) as T;
  const tools = (agent = "teacher", chatId = "chat-1") =>
    Object.fromEntries(toolSets.flatMap((t) => t.create({ chatId, agent })).map((t) => [t.name, t]));
  return { call, tools, instructions, emitted, dataDirectory, controller };
}

test("a folder source is indexed and searchable", async () => {
  const h = harness();
  await h.call("refresh");
  const state = await h.call<State>("state");
  assert.equal(state.error, null);
  assert.equal(state.settings.lang, "en", "English unless the learner picks Swedish");
  assert.deepEqual(state.source?.counts, { courses: 3, programmes: 1, school: 3, institutions: 1 });
  const hits = await h.call<Hit[]>("search", { query: "envariabel" });
  assert.equal(hits[0]?.ref, "se/uu/1MA013");
  assert.deepEqual(hits[0]?.ownerName, { sv: "Uppsala universitet", en: "Uppsala University" });
  assert.ok(fs.existsSync(path.join(h.dataDirectory, "index.json")), "the index is cached");
});

test("without a data source the state explains what to do", async () => {
  const h = harness({ source: "folder", folder: "" });
  await h.call("refresh");
  const state = await h.call<State>("state");
  assert.equal(state.source, null);
  assert.match(state.error ?? "", /Choose the folder/);
  await assert.rejects(h.call("search", { query: "x" }), /Choose the folder/);
});

test("registering a course follows a syllabus version and tells the agents", async () => {
  const h = harness();
  const view = await h.call<CourseView>("course", { ref: "se/uu/1MA013" });
  assert.equal(view.term, "2025-HT", "the version in force");
  assert.deepEqual(view.terms, ["2025-HT", "2022-HT", "2007-HT"]);
  await h.call("enrol", { ref: "se/uu/1MA013", term: "2022-HT" });
  const again = await h.call<CourseView>("course", { ref: "se/uu/1MA013" });
  assert.equal(again.term, "2022-HT", "the registered version is shown by default");
  const teacher = h.instructions.find((i) => i.agents.includes("teacher"))!;
  assert.match(teacher.text, /- Single Variable Calculus \[atlas:se\/uu\/1MA013@2022-HT\]/);
  await h.call("unenrol", { ref: "se/uu/1MA013" });
  assert.doesNotMatch(h.instructions.find((i) => i.agents.includes("teacher"))!.text, /registered these courses/);
});

test("the tutor reads a syllabus, links the lesson, and records outcomes only from that syllabus", async () => {
  const h = harness();
  const { atlas_read_course, atlas_record_outcome, atlas_find_courses } = h.tools("teacher", "chat-1");
  const found = await atlas_find_courses!.execute("c0", { query: "1MA013" });
  assert.match(found.content[0]!.text, /Single Variable Calculus \(1MA013\) \[atlas:se\/uu\/1MA013\]: Uppsala University/);
  const read = await atlas_read_course!.execute("c1", { ref: "[atlas:se/uu/1MA013@2022-HT]" });
  assert.match(read.content[0]!.text, /Syllabus valid from autumn 2022/);
  const state = await h.call<State>("state");
  assert.deepEqual(state.progress.sessions["chat-1"]?.term, "2022-HT");
  assert.deepEqual(state.sessions["chat-1"], { title: "Envariabelanalys", kind: "teaching", updatedAt: "2026-12-10T10:00:00Z" });

  // Without a version, the outcome is recorded against the syllabus the lesson is about.
  const recorded = await atlas_record_outcome!.execute("c2", { ref: "se/uu/1MA013", outcome: "LO2", status: "demonstrated" });
  assert.match(recorded.content[0]!.text, /shown 1 of \d+ outcomes/);
  const after = await h.call<State>("state");
  assert.equal(after.progress.outcomes["se/uu/1MA013@2022-HT"]?.LO2?.status, "demonstrated");
  assert.equal(after.progress.outcomes["se/uu/1MA013@2022-HT"]?.LO2?.by, "tutor");
  await assert.rejects(atlas_record_outcome!.execute("c3", { ref: "se/uu/1MA013", outcome: "LO99", status: "demonstrated" }), /not an outcome/);
  await assert.rejects(atlas_record_outcome!.execute("c4", { ref: "se/skolverket/MATE", outcome: "LO1", status: "demonstrated" }), /university courses/);
  assert.equal(h.tools("prober").atlas_record_outcome, undefined, "the prober only reads");
});

test("the learner marks outcomes, and school syllabi come with their subject's criteria", async () => {
  const h = harness();
  await h.call("mark", { ref: "se/uu/1MA013", term: "2025-HT", id: "LO1", status: "demonstrated" });
  let state = await h.call<State>("state");
  assert.equal(state.progress.outcomes["se/uu/1MA013@2025-HT"]?.LO1?.by, "learner");
  await h.call("mark", { ref: "se/uu/1MA013", term: "2025-HT", id: "LO1", status: null });
  state = await h.call<State>("state");
  assert.equal(state.progress.outcomes["se/uu/1MA013@2025-HT"], undefined);
  await assert.rejects(h.call("mark", { ref: "se/uu/1MA013", term: "2025-HT", id: "bad", status: null }), /outcome id/);

  const school = await h.call<SchoolView>("school", { ref: "se/skolverket/MATE1C00X" });
  assert.equal(school.parent?.code, "MATE");
  const { atlas_read_school_syllabus } = h.tools("practice");
  const read = await atlas_read_school_syllabus!.execute("s1", { ref: "MATMAT01c" });
  assert.match(read.content[0]!.text, /# Matematik 1c \(MATMAT01c\), Skolverket/);
});

test("settings are validated, and turning tools off removes every contribution", async () => {
  const h = harness();
  await assert.rejects(h.call("saveSettings", { folder: "relative" }), /absolute/);
  await assert.rejects(h.call("saveSettings", { repo: "not a repo" }), /owner\/name/);
  assert.equal(h.instructions.length, 3);
  await h.call("saveSettings", { agentTools: false });
  assert.equal(h.instructions.length, 0);
  assert.deepEqual(h.tools(), {});
  const state = await h.call<State>("saveSettings", { lang: "en" });
  assert.equal(state.settings.lang, "en");
});

test("a fresh install reads the public course-atlas repository from GitHub, downloading once", async () => {
  const sha = "d".repeat(40);
  await withFetch(
    {
      "https://api.github.com/repos/All-Light/course-atlas/commits/main": () => new Response(sha),
      [`https://codeload.github.com/All-Light/course-atlas/zip/${sha}`]: () => new Response(repoZip(`course-atlas-${sha}`)),
    },
    async (seen) => {
      const h = harness(null);
      const state = await h.call<State>("refresh");
      assert.equal(state.error, null);
      assert.deepEqual([state.settings.source, state.settings.repo, state.settings.ref], ["github", "All-Light/course-atlas", "main"]);
      assert.equal(state.source?.label, `All-Light/course-atlas@main (${sha.slice(0, 7)})`);
      assert.deepEqual(state.source?.counts, { courses: 3, programmes: 1, school: 3, institutions: 1 });
      const hits = await h.call<Hit[]>("search", { query: "1MA013" });
      assert.equal(hits[0]?.ref, "se/uu/1MA013");
      await h.call("refresh"); // same commit: checked, not downloaded again
      assert.equal(seen.filter((u) => u.startsWith("https://codeload.github.com/")).length, 1);
    },
  );
});

test("an untranslated English syllabus shows the Swedish original, and says so", async () => {
  const h = harness();
  const view = await h.call<CourseView>("course", { ref: "se/uu/1BG220", term: "2024-VT" });
  assert.equal(view.untranslated, true);
  assert.equal(view.syllabus?.lang, "sv");
  assert.ok(view.syllabus?.learning_outcomes?.length, "the original has the outcomes");
  const { atlas_read_course } = h.tools();
  const read = await atlas_read_course!.execute("c1", { ref: "se/uu/1BG220@2024-VT" });
  assert.match(read.content[0]!.text, /has not translated this syllabus into English; below is the Swedish original/);
  assert.match(read.content[0]!.text, /## Learning outcomes/);
  // In Swedish nothing is missing.
  await h.call("saveSettings", { lang: "sv" });
  const sv = await h.call<CourseView>("course", { ref: "se/uu/1BG220", term: "2024-VT" });
  assert.equal(sv.untranslated, false);
  assert.equal(sv.syllabus?.lang, "sv");
});

test("original links survive amendments, switches match wording, and catalogue entries stay read-only", async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "atlas-plans-"));
  fs.cpSync(FIXTURE, folder, { recursive: true });
  const dir = path.join(folder, "data/se/uu/courses/5AK250");
  fs.mkdirSync(path.join(dir, "syllabus"), { recursive: true });
  fs.writeFileSync(path.join(dir, "course.yaml"), "code: 5AK250\nkind: course\ntitle: {en: Classics}\n");
  for (const [term, texts] of [["2026-HT", ["Compare   sources", "Old"]], ["2026-HT.v2", ["New", "compare sources"]]] as const) {
    fs.writeFileSync(path.join(dir, "syllabus", term + ".en.yaml"), JSON.stringify({
      lang: "en", valid_from: "2026-HT", source: { url: "https://www.uu.se" }, extraction: { status: "accepted" },
      learning_outcomes: texts.map((text, i) => ({ id: "LO" + (i + 1), text })),
    }));
  }
  fs.appendFileSync(path.join(dir, "../1MA013/course.yaml"), "\ndiscontinued: true\n");
  const h = harness({ source: "folder", folder });
  const ref = "se/uu/5AK250";
  const old = { ref, term: "2026-HT", title: "Classics" };
  const amended = { ref, term: "2026-HT.v2" };
  assert.equal((await h.call<CourseView>("course", { ref })).term, amended.term);
  fs.writeFileSync(path.join(h.dataDirectory, "progress.json"), JSON.stringify({
    enrolments: [old, { ref: "se/uu/TKT2Y", term: null }], sessions: { "chat-1": old },
    outcomes: { [ref + "@" + old.term]: { LO1: { status: "demonstrated" }, LO2: { status: "needs_work" } } },
  }));
  assert.equal((await h.call<CourseView>("course", { ref })).term, old.term);
  const switched = await h.call<State>("enrol", amended);
  assert.equal(switched.progress.sessions["chat-1"]?.variant, 1);
  assert.equal(switched.progress.enrolments[0]?.variant, 2);
  assert.deepEqual(switched.progress.outcomes[ref + "@" + amended.term], { LO2: { status: "demonstrated" } });
  const tool = h.tools().atlas_read_course!;
  assert.match((await tool.execute("a", { ref })).content[0]!.text, /Autumn 2026 · Older/);
  assert.match((await tool.execute("b", { ref: ref + "@" + amended.term })).content[0]!.text, /Autumn 2026 \(amended\) · Current/);
  await h.call("mark", { ...amended, id: "LO2", status: "needs_work" });
  const back = await h.call<State>("enrol", old);
  assert.equal(back.progress.outcomes[ref + "@" + old.term]?.LO1?.status, "demonstrated");
  assert.equal(back.progress.outcomes[ref + "@" + amended.term]?.LO2?.status, "needs_work");
  assert.equal((await h.call<CourseView>("course", { ref: "se/uu/TKT2Y" })).record.kind, "program");
  await assert.rejects(h.call("enrol", { ref: "se/uu/TKT2Y" }), /read-only/);
  assert.equal((await h.call<Hit[]>("search", { query: "1MA013" }))[0]?.discontinued, true);
  await assert.rejects(h.call("enrol", { ref: "se/uu/1MA013" }), /discontinued/);
});

test("programme and package pages render catalogue text and no lesson or enrolment actions", async (t) => {
  const { renderCourse } = await import("../src/pages.ts");
  const text: string[] = [];
  const node = () => ({
    append() {}, replaceChildren() {}, remove() {}, setAttribute() {},
    set textContent(value: string) { text.push(value); },
  });
  const saved = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", { configurable: true, value: { createElement: node } });
  t.after(() => {
    if (saved) Object.defineProperty(globalThis, "document", saved);
    else Reflect.deleteProperty(globalThis, "document");
  });
  for (const kind of ["program", "package"]) {
    const page = {
      signal: new AbortController().signal,
      live() { assert.fail("catalogue entries must not mount course controls"); },
      shell: {
        lang: "en", ctx: { ui: { mountMarkdown(_: unknown, props: { text: string }) { text.push(props.text); } } },
        call: async () => ({ record: { code: "TEST", title: { en: "Test" }, kind,
          urls: { sv: "https://www.uu.se" }, description: { sv: "Beskrivning" }, eligibility: { en: "Requirements" } } }),
      },
    };
    renderCourse(page as unknown as Parameters<typeof renderCourse>[0], "se/uu/TEST", null, node() as unknown as HTMLElement, null);
  }
  await new Promise(resolve => setImmediate(resolve));
  assert.match(text.join(" "), /Programme.*Official page.*Swedish original.*Beskrivning.*Requirements.*Course package/);
  assert.doesNotMatch(text.join(" "), /Study|Practise|Add to my courses/);
});

test("the course handler returns the programme excerpt and its reverse link", async () => {
  const h = harness();
  const programme = await h.call<CourseView>("course", { ref: "se/uu/TKT2Y" });
  const entry = programme.curricula?.[0]?.groups?.[0]?.entries[0];
  assert.equal(entry?.ref, "se/uu/1MA013");
  const member = await h.call<CourseView>("course", { ref: entry!.ref });
  assert.equal(member.partOf?.[0]?.ref, programme.ref);
});
