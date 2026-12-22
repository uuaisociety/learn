import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { parseRef } from "../src/atlas.ts";
import { curriculumView, currentMembers, groupLabel, memberRow, type Curriculum, type Selection } from "../src/curriculum.ts";
import { curricula, readCourse } from "../src/data.ts";

const today = new Date(2026, 11, 22);
const root = process.env.ATLAS_TEST_ROOT;
const real = { skip: !root };
const ref = (code: string) => parseRef("se/uu/" + code)!;
const page = async (code: string, choice?: Selection) => curriculumView(await curricula.page(root!, ref(code)), "en", choice, today);
const rows = (view: ReturnType<typeof curriculumView>) => [...view.semesters.values()].flat(1).flatMap(g => g.entries);

test("the latest effective amendment precedes upcoming plans and history", () => {
  const docs: Curriculum[] = ["2027-HT", "2024-HT", "2024-HT", "2022-VT", "2027-VT"].map((valid_from, i) =>
    ({ source: { url: String(i) }, valid_from, variant: i === 2 ? 2 : 1, text: { sv: String(i) } }));
  const view = curriculumView(docs, "en", {}, today);
  assert.deepEqual(view.options.map(o => o.key), ["2024-HT.v2", "2027-VT", "2027-HT", "2024-HT", "2022-VT"]);
  assert.equal(view.selected?.label, "Plan for Autumn 2024 (amended)");
  assert.equal(view.prose?.sv, "2");
  assert.equal(curriculumView(docs, "en", { revision: "2024-HT" }, today).prose?.sv, "1");
  assert.equal(curriculumView(docs, "en", {}, new Date(2020, 0)).selected?.key, "2022-VT");
});

test("TKT2Y filters explicit specialisation headings and keeps shared semesters and packages", real, async () => {
  const materials = await page("TKT2Y");
  assert.deepEqual([...materials.tracks.keys()], ["Inriktning material", "Inriktning läkemedel"]);
  assert.equal(materials.semesters.size, 10);
  assert.match(materials.semesters.get(5)![0]!.requirement!.sv!, /obligatoriska/);
  const medicines = await page("TKT2Y", { track: "Inriktning läkemedel" });
  for (const [view, has, missing] of [[materials, "1KB211", "1KB444"], [medicines, "1KB444", "1KB211"]] as const) {
    const entries = rows(view);
    assert.ok(entries.some(e => e.code === has));
    assert.ok(!entries.some(e => e.code === missing));
    assert.ok(entries.some(e => e.ref === "se/uu/TS002"));
    assert.equal(memberRow(entries[0]!, "en").status, "Compulsory");
    assert.equal(entries[0]!.ref, "se/uu/1KB016");
    assert.equal(memberRow(entries.find(e => e.code === has)!, "en").status, "Conditionally compulsory");
  }
});

test("track-specific revision lists hide discontinued tracks until requested", real, async () => {
  const normal = await page("TMA2M", { track: "TILM" });
  assert.equal(normal.discontinued, true);
  assert.ok(!normal.tracks.has("TILM"));
  assert.notEqual(normal.active, "TILM");
  const old = await page("TMA2M", { track: "TILM", showDiscontinued: true });
  assert.match(old.tracks.get("TILM")!, /Discontinued/);
  assert.equal(old.selected?.label, "Plan for Autumn 2011 (amended)");
  assert.equal(old.options.length, 2);
  assert.ok(rows(old).length);
  const foundation = await page("BASAR", { track: "KAND" });
  assert.equal(foundation.tracks.size, 4);
  assert.equal(memberRow(rows(foundation)[0]!, "en").credits, "2 weeks");
});

test("source periods, shared pools, unmarked status, imports and unresolved UU links", real, async () => {
  const bachelor = await page("TDV1K");
  assert.equal(groupLabel(bachelor.semesters.get(1)![0]!, "en"), "Period 1");
  assert.equal(memberRow(rows(bachelor)[0]!, "en").status, undefined);
  const biology = await page("TBI2M");
  assert.equal(biology.tracks.size, 0);
  assert.ok(rows(biology).length > 20);
  const medicine = rows(await page("MLA2Y"));
  const resolved = medicine.find(e => e.code === "3AM041")!;
  assert.equal((await readCourse(root!, parseRef(resolved.ref)!))?.record.kind, "course");
  const unresolved = memberRow(medicine.find(e => e.code === "3PA025")!, "en");
  assert.ok(unresolved.title && unresolved.credits);
  assert.equal(unresolved.ref, undefined);
  assert.equal(unresolved.url, "https://www.uu.se/utbildning/kurs?query=3PA025");
});

test("law retains UU prose and MV001 is one flat, dated package with course links", real, async () => {
  const law = await page("JJU2Y");
  assert.equal(law.semesters.size, 0);
  assert.match(law.prose!.sv!, /Juristprogrammet/);
  assert.match(law.url!, /^https:\/\/www.uu.se\//);
  const docs = await curricula.page(root!, ref("MV001"));
  const pack = curriculumView(docs, "en", {}, today);
  assert.equal(pack.snapshot, "22 December 2026");
  assert.deepEqual([...pack.semesters.keys()], [undefined]);
  assert.deepEqual([...currentMembers(docs, today)], ["se/uu/1MV016", "se/uu/1MV071", "se/uu/1MV084"]);
  assert.ok(rows(pack).every(e => !memberRow(e, "en").status));
});

test("only the latest package snapshot supplies rows and reverse links", async t => {
  const checkout = await mkdtemp(join(tmpdir(), "atlas-snapshots-"));
  t.after(() => rm(checkout, { recursive: true, force: true }));
  const dir = join(checkout, "data/se/uu/programs/MV001/curriculum");
  await mkdir(dir, { recursive: true });
  for (const [snapshot, code] of [["2026-12-22", "1MV016"], ["2026-12-15", "1MV071"]] as const) {
    await writeFile(join(dir, snapshot + ".yaml"), JSON.stringify({
      snapshot, source: { url: "https://www.uu.se/utbildning/kurs?query=MV001" },
      entries: [{ code, ref: "se/uu/" + code, title: { en: code }, status: "unspecified" }],
    }));
  }
  const docs = await curricula.page(checkout, ref("MV001"));
  assert.equal(docs.length, 1);
  assert.equal(curriculumView(docs, "en").snapshot, "22 December 2026");
  assert.deepEqual([...currentMembers(docs, today)], ["se/uu/1MV016"]);
});
