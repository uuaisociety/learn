/** Shared test helpers: a fixture repository archive and a scripted fetch. */
import fs from "node:fs";
import path from "node:path";
import { strToU8, zipSync } from "fflate";

export const FIXTURE = path.join(import.meta.dirname, "fixtures", "atlas");

/** A GitHub-style zip (`<root>/...`) holding the whole fixture `data/` tree plus extras. */
export function repoZip(root = "course-atlas-abc", extra: Record<string, string> = {}): Uint8Array<ArrayBuffer> {
  const files: Record<string, Uint8Array> = { [`${root}/README.md`]: strToU8("# course-atlas") };
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else files[`${root}/${path.relative(FIXTURE, full).split(path.sep).join("/")}`] = fs.readFileSync(full);
    }
  };
  walk(path.join(FIXTURE, "data"));
  for (const [name, text] of Object.entries(extra)) files[name] = strToU8(text);
  return new Uint8Array(zipSync(files)); // ArrayBuffer-backed, as fetch's Response wants
}

/** Replace global fetch with fixed routes for the duration of `run`. */
export async function withFetch<T>(routes: Record<string, () => Response>, run: (seen: string[]) => Promise<T>): Promise<T> {
  const real = globalThis.fetch;
  const seen: string[] = [];
  globalThis.fetch = (async (url: string | URL) => {
    seen.push(String(url));
    const route = routes[String(url)];
    return route ? route() : new Response("not found", { status: 404 });
  }) as typeof fetch;
  try {
    return await run(seen);
  } finally {
    globalThis.fetch = real;
  }
}
