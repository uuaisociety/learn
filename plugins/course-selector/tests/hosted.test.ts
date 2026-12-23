/** Hosted mode (UUAIS Learning System): data baked into the image via UUAIS_ATLAS_DIR,
 *  shared by every student; nothing derived from it is stored per student; no network. */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { PluginBackendContext } from "learnharness-plugin-api";
import type { Hit, State } from "../src/protocol.ts";
import { FIXTURE, withFetch } from "./helpers.ts";

process.env.UUAIS_ATLAS_DIR = FIXTURE; // must be set before the backend module loads
const { activate } = await import("../src/backend.ts");

function student(settings: Record<string, unknown> | null) {
  const dataDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "lh-course-selector-hosted-"));
  if (settings) fs.writeFileSync(path.join(dataDirectory, "settings.json"), JSON.stringify(settings));
  const handlers = new Map<string, (input: unknown) => unknown>();
  const ctx = {
    dataDirectory,
    signal: new AbortController().signal,
    handle: (name: string, fn: (input: unknown) => unknown) => (handlers.set(name, fn), () => handlers.delete(name)),
    events: { emit: () => {}, on: () => () => {} },
    learning: { listSessions: () => [] },
    registerInstructions: () => () => {},
    registerTools: () => () => {},
    cleanup: () => {},
  } as unknown as PluginBackendContext;
  activate(ctx);
  const call = async <T>(name: string, input?: unknown) => (await handlers.get(name)!(input)) as T;
  return { call, dataDirectory };
}

test("hosted: every student reads the baked-in data, with no download and no per-student index", async () => {
  await withFetch({}, async (seen) => {
    const fresh = student(null); // a fresh install would otherwise download from GitHub
    const github = student({ source: "github", repo: "someone/else", ref: "main" }); // settings are ignored when hosted
    for (const s of [fresh, github]) {
      await s.call("refresh");
      const state = await s.call<State>("state");
      assert.equal(state.error, null);
      assert.deepEqual(state.source?.counts, { courses: 3, programmes: 1, school: 3, institutions: 1 });
      const hits = await s.call<Hit[]>("search", { query: "envariabel" });
      assert.equal(hits[0]?.ref, "se/uu/1MA013");
      assert.ok(!fs.existsSync(path.join(s.dataDirectory, "index.json")), "the shared index is not written into the student's store");
      assert.ok(!fs.existsSync(path.join(s.dataDirectory, "snapshots")), "nothing is downloaded");
    }
    assert.deepEqual(seen, [], "no network access in hosted mode");
  });
});

test("the vendored Change control can update and clear a saved budget without changing its estimate", async () => {
  const { call, dataDirectory } = student(null);
  const ref = "se/uu/1MA013";
  const budget = { hours: [10, 20], estimate: 15, goal: "Pass the exam", setAt: "2026-12-01" };
  fs.writeFileSync(path.join(dataDirectory, "progress.json"), JSON.stringify({ budgets: { [ref]: budget } }));
  await assert.rejects(call("budget", { ref, hours: [40, 20] }), /valid range/);
  const changed = (await call<State>("budget", { ref, hours: [20, 40] })).progress.budgets![ref]!;
  assert.deepEqual(changed.hours, [20, 40]);
  assert.equal(changed.estimate, budget.estimate);
  assert.equal((await call<State>("budget", { ref, hours: null })).progress.budgets![ref], undefined);
});
