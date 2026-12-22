import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import {
  courseForModel,
  parseRef,
  parseVersionFiles,
  pickVersion,
  requirementsText,
  resolveRef,
  schoolForModel,
  schoolTitle,
  search,
  termOf,
} from "../src/atlas.ts";
import { buildIndex, readCourse, readSchool, readSyllabus } from "../src/data.ts";

export const FIXTURE = path.join(import.meta.dirname, "fixtures", "atlas");

test("references parse with and without a version, and reject paths", () => {
  assert.deepEqual(parseRef("se/uu/1MA013"), { country: "se", owner: "uu", code: "1MA013" });
  assert.deepEqual(parseRef("[atlas:se/uu/1MA013@2025-HT]"), { country: "se", owner: "uu", code: "1MA013", term: "2025-HT" });
  assert.deepEqual(parseRef("se/uu/UFÖ1Y"), { country: "se", owner: "uu", code: "UFÖ1Y" });
  for (const bad of ["../etc/passwd", "se/uu/../x", "se/uu/1MA013@2025-XX", "se//1MA013", 42])
    assert.equal(parseRef(bad), null, String(bad));
});

test("the syllabus in force today is chosen, not one decided for a later term", () => {
  const files = parseVersionFiles(["2025-HT.sv.yaml", "2025-HT.en.yaml", "2027-HT.sv.yaml", "2013-HT.v2.sv.yaml", "2013-HT.sv.yaml", "notes.txt"]);
  assert.deepEqual(files.map((f) => `${f.term}.v${f.variant}.${f.lang}`), [
    "2027-HT.v1.sv",
    "2025-HT.v1.en",
    "2025-HT.v1.sv",
    "2013-HT.v2.sv",
    "2013-HT.v1.sv",
  ]);
  const today = new Date("2026-12-10T12:00:00Z");
  assert.equal(termOf(today), "2026-HT");
  assert.equal(pickVersion(files, "sv", null, today)?.file, "2025-HT.sv.yaml");
  assert.equal(pickVersion(files, "en", null, today)?.file, "2025-HT.en.yaml");
  assert.equal(pickVersion(files, "en", "2013-HT", today)?.file, "2013-HT.sv.yaml", "a legacy term stays on the original");
  assert.equal(pickVersion(files, "en", "2013-HT.v2", today)?.file, "2013-HT.v2.sv.yaml");
  assert.equal(pickVersion(files, "sv", null, new Date("2028-02-01"))?.file, "2027-HT.sv.yaml");
  assert.equal(pickVersion([], "sv"), null);
});

test("the index covers institutions, programmes and school syllabi, and search folds diacritics", async () => {
  const index = await buildIndex(FIXTURE, "rev-1");
  assert.equal(index.owners["se/uu"]?.name.sv, "Uppsala universitet");
  assert.equal(index.owners["se/skolverket"]?.national, true);
  const kinds = index.entries.map((e) => `${e.kind}:${e.code}`).sort();
  assert.deepEqual(kinds, [
    "course:1BG220",
    "course:1MA013",
    "course:1MA348",
    "program:TKT2Y",
    "school-course:MATE1C00X",
    "school-course:MATMAT01c",
    "school-subject:MATE",
  ]);
  assert.equal(search(index, "1ma013")[0]?.entry.code, "1MA013", "codes match case-insensitively");
  assert.equal(search(index, "grundlaggande")[0]?.entry.code, "1MA348", "å/ä/ö optional");
  assert.equal(search(index, "calculus")[0]?.entry.code, "1MA013", "English titles match");
  assert.deepEqual(search(index, "matematik", { scope: "school" }).map((h) => h.entry.code).sort(), ["MATE", "MATE1C00X", "MATMAT01c"]);
  assert.equal(search(index, "matematik", { scope: "university" }).length, 0);
  assert.deepEqual(resolveRef(index, "1MA013@2022-HT"), { country: "se", owner: "uu", code: "1MA013", term: "2022-HT" });
  assert.equal(resolveRef(index, "nope"), null);
});

test("the tutor's copy of a syllabus shows outcomes with progress, exams, requirements and caveats", async () => {
  const ref = parseRef("se/uu/1MA013")!;
  const found = (await readCourse(FIXTURE, ref))!;
  const version = pickVersion(found.files, "sv", "2025-HT")!;
  const syllabus = await readSyllabus(FIXTURE, ref, version);
  const text = courseForModel({
    ref,
    course: found.record,
    ownerName: "Uppsala universitet",
    syllabus,
    terms: ["2025-HT", "2022-HT", "2007-HT"],
    marks: { LO1: { status: "demonstrated" }, LO3: { status: "needs_work" } },
    lang: "sv",
  });
  assert.match(text, /^# Envariabelanalys \(1MA013\), Uppsala universitet/);
  assert.match(text, /Reference: \[atlas:se\/uu\/1MA013@2025-HT\]/);
  assert.match(text, /Other versions: 2022-HT, 2007-HT/);
  assert.match(text, /## Learning outcomes \(1 of 11 shown by the learner\)/);
  assert.match(text, /- LO1: redogöra för begreppen gränsvärde.* \[shown\]/);
  assert.match(text, /- LO3: .*\[needs work\]/);
  assert.match(text, /- Skriftligt prov vid kursens slut: 8 hp/);
  assert.match(text, /Grundläggande algebra \(1MA348\) \(may be taken at the same time\) \*\*or\*\*/);
  assert.match(text, /Source: https:\/\/www\.uu\.se\/utbildning\/kursplan\?query=50939/);
  const uncertain = courseForModel({ ref, course: found.record, ownerName: "UU", syllabus: await readSyllabus(FIXTURE, ref, pickVersion(found.files, "sv", "2007-HT")!), terms: [], marks: {}, lang: "sv" });
  assert.match(uncertain, /Note: these fields were extracted with less certainty: .*modules/);
});

test("requirements render as options of AND-groups of OR-choices", () => {
  const lines = requirementsText({
    alternatives: [
      { all_of: [{ any_of: [{ kind: "credits", min: 60, field: "biologi" }] }, { any_of: [{ kind: "school_course", name: "Engelska 6" }] }] },
      { all_of: [{ any_of: [{ kind: "degree", name: "lärarexamen" }] }] },
    ],
    equivalent_ok: true,
  });
  assert.deepEqual(lines, [
    "- Option 1, all of:",
    "  - at least 60 credits in biologi",
    "  - Engelska 6 (upper secondary)",
    "- Option 2, all of:",
    "  - lärarexamen",
    "- (equivalent knowledge is accepted)",
  ]);
});

test("a Gy25 level reads with its subject's grading criteria", async () => {
  const level = (await readSchool(FIXTURE, parseRef("se/skolverket/MATE1C00X")!))!;
  const subject = (await readSchool(FIXTURE, parseRef("se/skolverket/MATE")!))!;
  assert.equal(level.kind, "course");
  assert.equal(subject.kind, "subject");
  assert.deepEqual(schoolTitle(level.record), { sv: "Matematik nivå 1c" });
  const text = schoolForModel({ ref: parseRef("se/skolverket/MATE1C00X")!, record: level.record, parent: subject.record, kind: level.kind });
  assert.match(text, /## Central content/);
  assert.match(text, /## Grading criteria \(betygskriterier\), from the subject MATE/);
  assert.match(text, /### E\n/);
});
