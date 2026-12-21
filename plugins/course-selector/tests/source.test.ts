import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { strToU8, zipSync } from "fflate";
import { checkFolder, downloadSnapshot, extractData, folderSnapshot, latestCommit } from "../src/source.ts";
import { FIXTURE, repoZip, withFetch } from "./helpers.ts";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "lh-atlas-source-"));

test("a folder must be an absolute checkout with data/", async () => {
  assert.match(checkFolder("") ?? "", /Choose the folder/);
  assert.match(checkFolder("relative/path") ?? "", /absolute/);
  assert.match(checkFolder(tmp()) ?? "", /no data\//);
  assert.equal(checkFolder(FIXTURE), null);
  const snap = await folderSnapshot(FIXTURE);
  assert.equal(snap.root, FIXTURE);
  assert.match(snap.revision, /^folder:14:\d+$/);
});

test("only data/*.yaml is extracted from an archive; traversal and other files are skipped", () => {
  const target = tmp();
  const zip = repoZip("course-atlas-abc", {
    "course-atlas-abc/data/../../evil.yaml": "x: 1",
    "course-atlas-abc/src/atlas/cli.py": "print()",
    "course-atlas-abc/data/notes.txt": "not yaml",
  });
  assert.equal(extractData(zip, path.join(target, "out")), 14, "every fixture data file, nothing else");
  assert.ok(fs.existsSync(path.join(target, "out/data/se/uu/courses/1MA013/course.yaml")));
  assert.ok(!fs.existsSync(path.join(target, "evil.yaml")) && !fs.existsSync(path.join(target, "out/src")));
});

test("GitHub: the branch's commit is resolved, downloaded once into its own folder, older copies removed", async () => {
  const sha = "a".repeat(40);
  const dir = tmp();
  fs.mkdirSync(path.join(dir, "b".repeat(40)));
  await withFetch(
    {
      "https://api.github.com/repos/owner/course-atlas/commits/main": () => new Response(`${sha}\n`),
      [`https://codeload.github.com/owner/course-atlas/zip/${sha}`]: () => new Response(repoZip(`course-atlas-${sha}`)),
    },
    async () => {
      assert.equal(await latestCommit("owner/course-atlas", "main"), sha);
      const snap = await downloadSnapshot(dir, "owner/course-atlas", "main", sha);
      assert.equal(snap.root, path.join(dir, sha));
      assert.equal(snap.revision, `github:owner/course-atlas@${sha}`);
      assert.ok(fs.existsSync(path.join(snap.root, "data/se/uu/institution.yaml")));
      assert.deepEqual(fs.readdirSync(dir), [sha]);
    },
  );
});

test("GitHub: bad names are refused before any request, and missing repositories explained", async () => {
  await assert.rejects(latestCommit("not a repo", "main"), /owner\/name/);
  await assert.rejects(latestCommit("owner/repo", "../main"), /branch or tag/);
  await withFetch({}, async () => {
    await assert.rejects(latestCommit("owner/missing", "main"), /GitHub has no owner\/missing/);
  });
  const sha = "c".repeat(40);
  await withFetch({ [`https://codeload.github.com/owner/empty/zip/${sha}`]: () => new Response(zipSync({ "empty-x/README.md": strToU8("hi") })) }, async () => {
    await assert.rejects(downloadSnapshot(tmp(), "owner/empty", "main", sha), /no data\/ files/);
  });
});
