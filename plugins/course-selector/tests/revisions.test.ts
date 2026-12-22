import assert from "node:assert/strict";
import { test } from "node:test";
import {
  courseForModel, hasBody, parseRef, parseVersionFiles, planLabel, planVersions, resolvePlan,
  type CourseRecord, type SyllabusRecord,
} from "../src/atlas.ts";
import { readCourse, readSyllabus } from "../src/data.ts";

const today = new Date("2026-12-22T12:00:00Z");
const listed = (valid_from: string, variant = 1, id = "50939") => ({
  id, valid_from, variant, languages: { en: { status: "failed" as const, reason: "503" } },
});
const course: CourseRecord = { code: "5AK250", institution: "uu", kind: "course", title: { en: "Classics" } };

test("current status follows the inventory even for long-lived and UUID-era plans", () => {
  for (const [code, current, other] of [
    ["1BG048", "2026-HT", "2022-VT"], ["1BG025", "2016-VT", "2012-VT"], ["1MA013", "2025-HT", "2027-HT"],
  ] as const) {
    const uuid = "09b56dc7-a4e0-11f0-a55c-2965f29b40d5";
    const inventory = [listed(other), listed(current, 1, code === "1BG048" ? uuid : "50939")];
    const plans = planVersions({ published_syllabi: inventory }, [], today);
    assert.equal(plans.find(p => p.status === "Current")?.key, current, code);
    assert.equal(plans.find(p => p.key === other)?.status, code === "1MA013" ? "Upcoming" : "Older");
  }
});

test("a failed amendment supersedes the downloaded original without borrowing its text", async () => {
  const record: CourseRecord = { ...course, published_syllabi: [
    { ...listed("2026-HT"), languages: { en: { status: "fetched", available: true } } }, listed("2026-HT", 2, "0fd19c0a-1c81-11f1-84d1-4c27b6f345b5"), listed("2027-HT"),
  ] };
  const files = parseVersionFiles(["2026-HT.en.yaml", "2027-HT.sv.yaml"]);
  const view = await resolvePlan(record, files, "en", null, async () => assert.fail("wrong plan"), today);
  assert.equal(view.term, "2026-HT.v2");
  assert.equal(view.syllabus, null);
  assert.deepEqual(view.plans.map(p => [p.key, p.status, p.available]), [
    ["2027-HT", "Upcoming", true], ["2026-HT.v2", "Current", false], ["2026-HT", "Older", true],
  ]);
  assert.equal(planLabel(view.term, "en"), "Autumn 2026 (amended)");
  assert.equal(planVersions({ ...course, published_syllabi: [] }, files, today).some(p => p.status === "Current"), false);
  assert.equal(parseRef("se/uu/5AK250@2026-HT.v2")?.term, view.term);
  assert.equal(parseRef("se/uu/5AK250@2026-HT.v0"), null);
});

test("English assessment alone does not hide Swedish outcomes, and English prose stays untracked", async () => {
  const files = parseVersionFiles(["2022-HT.en.yaml", "2022-HT.sv.yaml"]);
  const local = (lang: string): SyllabusRecord => ({
    course: "1TV442", institution: "uu", lang, valid_from: "2022-HT",
    source: { url: "https://www.uu.se/" + lang, sha256: "" }, extraction: { status: "needs_review", fields: {}, pipeline: "" },
    sections: lang === "en" ? { assessment: "Written exam" } : { content: "Vatten", assessment: "Tentamen" },
    learning_outcomes: lang === "sv" ? [{ id: "LO1", text: "Förklara" }] : undefined,
  });
  assert.equal(hasBody(local("en")), false);
  for (const prose of [false, true]) {
    const view = await resolvePlan(course, files, "en", null, async f => {
      const record = local(f.lang);
      if (prose && f.lang === "en") record.sections!.learning_outcomes = "Describe the water cycle.";
      return record;
    }, today);
    assert.equal(view.syllabus?.sections?.assessment, "Written exam");
    assert.equal(view.syllabus?.sections?.content, "Vatten");
    assert.ok(view.fallback.includes("content"));
    assert.equal(view.syllabus?.learning_outcomes?.[0]?.text, prose ? undefined : "Förklara");
    const text = courseForModel({ ...view, ref: parseRef("se/uu/1TV442")!, ownerName: "UU", lang: "en", marks: {},
      course: { ...course, description: { sv: "Grundvatten" } } });
    assert.match(text, /Autumn 2022 · Current/);
    assert.match(text, /Swedish original\n\nGrundvatten/);
    if (prose) assert.match(text, /not tracked\)\nDescribe the water cycle/);
  }
});

const checkout = process.env.ATLAS_TEST_ROOT;
test("UU inventory and bilingual source records from the Stage A checkout", { skip: !checkout }, async () => {
  async function load(code: string) {
    const ref = parseRef("se/uu/" + code)!;
    const { record, files } = (await readCourse(checkout!, ref))!;
    return resolvePlan(record, files, "en", null, file => readSyllabus(checkout!, ref, file), today);
  }
  for (const [code, key] of Object.entries({ "1BG048": "2026-HT", "5AK250": "2026-HT.v2", "1MA013": "2025-HT", "1BG025": "2016-VT" })) {
    const view = await load(code);
    assert.equal(view.term, key);
    assert.equal(view.plans.find(p => p.status === "Current")?.key, key);
    if (code === "1MA013") assert.equal(view.plans[0]?.status, "Upcoming");
  }
  for (const code of ["1TV442", "2ST076"]) {
    const view = await load(code);
    assert.ok(view.fallback.includes("learning_outcomes"));
    assert.ok(view.fallback.includes("content"));
    assert.ok(!view.fallback.includes("assessment"));
    assert.ok(view.syllabus?.learning_outcomes?.length);
  }
  const { syllabus } = await load("1DL400");
  assert.ok(!syllabus?.learning_outcomes?.length && syllabus?.sections?.learning_outcomes);
});
