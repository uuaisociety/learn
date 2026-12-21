/**
 * Where course-atlas data comes from:
 *  - a folder: a local checkout of the repository, read in place;
 *  - GitHub: a repository and branch; the plugin downloads that commit's archive once,
 *    keeps its `data/` in the plugin's data directory, and checks for a newer commit.
 * Either way the rest of the plugin sees a root directory that contains `data/`.
 */
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { unzipSync } from "fflate";

export interface Snapshot {
  root: string;
  /** Changes whenever the data may have changed; keys the search index cache. */
  revision: string;
  /** For people: "folder …" or "owner/repo@abc1234". */
  label: string;
  updatedAt: string;
}

export const REPO = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/;
export const GIT_REF = /^(?!.*\.\.)[A-Za-z0-9._/-]{1,100}$/;
const SHA = /^[0-9a-f]{40}$/;
const MAX_ARCHIVE = 512 * 1024 * 1024;
const USER_AGENT = "learnharness-course-atlas";

// ── Folder ──────────────────────────────────────────────────────────────────────

export function checkFolder(folder: string): string | null {
  if (!folder.trim()) return "Choose the folder of a course-atlas checkout.";
  if (!path.isAbsolute(folder)) return "Use an absolute path.";
  const data = path.join(folder, "data");
  try {
    if (!fs.statSync(data).isDirectory()) return "That folder has no data/ directory.";
  } catch {
    return "That folder has no data/ directory.";
  }
  return null;
}

/** Cheap fingerprint of a working tree: file count and newest modification time. */
export async function folderRevision(folder: string): Promise<string> {
  let count = 0;
  let newest = 0;
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await fsp.readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.isFile() && entry.name.endsWith(".yaml")) {
        count++;
        newest = Math.max(newest, (await fsp.stat(full)).mtimeMs);
      }
    }
  };
  await walk(path.join(folder, "data"));
  return `folder:${count}:${Math.floor(newest)}`;
}

export async function folderSnapshot(folder: string): Promise<Snapshot> {
  const problem = checkFolder(folder);
  if (problem) throw new Error(problem);
  const revision = await folderRevision(folder);
  return { root: folder, revision, label: `folder ${folder}`, updatedAt: new Date().toISOString() };
}

// ── GitHub ──────────────────────────────────────────────────────────────────────

/** The commit a branch or tag points at, via the GitHub API (no token needed). */
export async function latestCommit(repo: string, ref: string, signal?: AbortSignal): Promise<string> {
  if (!REPO.test(repo)) throw new Error("Write the repository as owner/name.");
  if (!GIT_REF.test(ref)) throw new Error("Not a valid branch or tag name.");
  const res = await fetch(`https://api.github.com/repos/${repo}/commits/${encodeURIComponent(ref)}`, {
    headers: { Accept: "application/vnd.github.sha", "User-Agent": USER_AGENT },
    signal,
  });
  if (res.status === 404 || res.status === 422) throw new Error(`GitHub has no ${repo} with a branch or tag ${ref}.`);
  if (res.status === 403 || res.status === 429) throw new Error("GitHub's rate limit was reached; try again later.");
  if (!res.ok) throw new Error(`GitHub answered ${res.status}.`);
  const sha = (await res.text()).trim();
  if (!SHA.test(sha)) throw new Error("GitHub did not return a commit.");
  return sha;
}

/**
 * Write the `data/` files of a repository zip archive into `target`. Archive entries
 * are `<repo>-<sha>/<path>`; anything outside `data/`, any absolute or `..` path, and
 * anything that is not a YAML file is skipped.
 */
export function extractData(archive: Uint8Array, target: string): number {
  let written = 0;
  const files = unzipSync(archive, {
    filter: (file) => /^[^/]+\/data\/.+\.yaml$/.test(file.name),
  });
  for (const [name, bytes] of Object.entries(files)) {
    const rel = name.slice(name.indexOf("/") + 1);
    const parts = rel.split("/");
    if (parts.some((p) => p === ".." || p === "" || p.includes("\\")) || path.isAbsolute(rel)) continue;
    const out = path.join(target, ...parts);
    if (!out.startsWith(target + path.sep)) continue;
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, bytes);
    written++;
  }
  return written;
}

/** Download a commit's archive into `<dir>/<sha>/data/`, replacing older copies. */
export async function downloadSnapshot(dir: string, repo: string, ref: string, sha: string, signal?: AbortSignal): Promise<Snapshot> {
  const res = await fetch(`https://codeload.github.com/${repo}/zip/${sha}`, { headers: { "User-Agent": USER_AGENT }, signal });
  if (!res.ok) throw new Error(`Downloading ${repo} failed (${res.status}).`);
  const length = Number(res.headers.get("content-length") ?? 0);
  if (length > MAX_ARCHIVE) throw new Error("The repository archive is too large.");
  const archive = new Uint8Array(await res.arrayBuffer());
  if (archive.byteLength > MAX_ARCHIVE) throw new Error("The repository archive is too large.");
  fs.mkdirSync(dir, { recursive: true });
  const staging = path.join(dir, `.incoming-${sha}`);
  fs.rmSync(staging, { recursive: true, force: true });
  try {
    const count = extractData(archive, staging);
    if (!count) throw new Error(`${repo}@${ref} has no data/ files; is it a course-atlas repository?`);
    const final = path.join(dir, sha);
    fs.rmSync(final, { recursive: true, force: true });
    fs.renameSync(staging, final);
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
  for (const name of fs.readdirSync(dir)) if (name !== sha) fs.rmSync(path.join(dir, name), { recursive: true, force: true });
  return githubSnapshot(dir, repo, ref, sha, new Date().toISOString());
}

export function githubSnapshot(dir: string, repo: string, ref: string, sha: string, updatedAt: string): Snapshot {
  return { root: path.join(dir, sha), revision: `github:${repo}@${sha}`, label: `${repo}@${ref} (${sha.slice(0, 7)})`, updatedAt };
}
