/** Shared by the desktop and hosted readers, which use different YAML parsers. */
import fs from "node:fs/promises";
import path from "node:path";
import { parseRef, termOf, type AtlasIndex, type LangMap, type Ref } from "./atlas.ts";
import { currentMembers, type Curriculum, type Member } from "./curriculum.ts";

export interface ParentProgramme { ref: string; title: LangMap }

export function curriculumReader(read: (file: string) => Promise<Curriculum>) {
  async function documents(root: string, r: Ref) {
    const dir = path.join(root, "data", r.country, r.owner, "programs", r.code, "curriculum");
    const names = await fs.readdir(dir).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return [];
      throw error;
    });
    const files = names.filter(name => name.endsWith(".yaml")).sort();
    // The programme syllabus has its own revision sequence. Prefer the study plan.
    const outlines = files.filter(name => name.startsWith("studieplan-"));
    const snapshot = files.findLast(name => /^\d{4}-\d{2}-\d{2}\.yaml$/.test(name));
    const selected = snapshot ? [snapshot] : outlines.length ? outlines : files;
    return Promise.all(selected.map(file => read(path.join(dir, file))));
  }

  // Drop extraction metadata and duplicated prose before sending a page to the client.
  async function page(root: string, r: Ref): Promise<Curriculum[]> {
    const member = ({ code, title, credits, status, ref }: Member) => ({ code, title, credits, status, ref });
    return (await documents(root, r)).map(({ source, english_source, snapshot, valid_from, variant, track, text, entries, groups }) => ({
      source: { url: source.url }, english_source: english_source && { url: english_source.url },
      snapshot, valid_from, variant, track, text: groups ? undefined : text,
      entries: entries?.map(member), groups: groups?.map(group => ({ ...group, entries: group.entries.map(member) })),
    }));
  }

  // Retain references only. The full plans are read on demand for a single page.
  async function memberships(root: string, index: AtlasIndex, today: Date) {
    const result = new Map<string, ParentProgramme[]>();
    for (const { ref, title, kind } of index.entries) {
      if (kind !== "program" && kind !== "package") continue;
      const r = parseRef(ref);
      if (!r) continue;
      // A broken programme must not make unrelated course pages unavailable.
      const records = await documents(root, r).catch(() => []);
      for (const member of currentMembers(records, today)) {
        const list = result.get(member) ?? [];
        list.push({ ref, title });
        result.set(member, list);
      }
    }
    return result;
  }

  const cache = new WeakMap<AtlasIndex, { term: string; pending: ReturnType<typeof memberships> }>();
  function parents(root: string, index: AtlasIndex) {
    const today = new Date();
    const term = termOf(today);
    const cached = cache.get(index);
    if (cached?.term === term) return cached.pending;
    const pending = memberships(root, index, today);
    cache.set(index, { term, pending });
    pending.catch(() => cache.delete(index));
    return pending;
  }
  return { page, parents };
}
