/**
 * Read-only course-atlas data for the hosted Course selector (UUAIS_ATLAS_DIR, the
 * folder that contains `data/`, baked into the image). The search index is built once
 * per process and shared by every student; nothing derived from it is stored per
 * student. Mirrors plugins/course-selector/src/data.ts, which needs the `yaml`
 * package; the app parses with js-yaml's YAML 1.2 core schema instead, so dates
 * stay strings as they do there.
 */
import fs from "node:fs/promises";
import path from "node:path";
import { curriculumReader } from "../../plugins/course-selector/src/curriculum-files.ts";
import { CORE_SCHEMA, load } from "js-yaml";
import {
	authorityName,
	fold,
	INDEX_VERSION,
	parseVersionFiles,
	versionKey,
	schoolTitle,
	type AtlasIndex,
	type CourseRecord,
	type LangMap,
	type Ref,
	type SchoolRecord,
	type SyllabusRecord,
	type VersionFile,
} from "../../plugins/course-selector/src/atlas.ts";

async function readYaml<T>(file: string): Promise<T> {
	return load(await fs.readFile(file, "utf8"), { schema: CORE_SCHEMA }) as T;
}
const exists = (file: string) => fs.stat(file).then(() => true, () => false);

function courseDir(root: string, r: Ref): string {
	return path.join(root, "data", r.country, r.owner, "courses", r.code);
}

export async function readCourse(root: string, r: Ref): Promise<{ record: CourseRecord; files: VersionFile[]; dir: string } | null> {
	for (const [dir, name] of [
		[courseDir(root, r), "course.yaml"],
		[path.join(root, "data", r.country, r.owner, "programs", r.code), "program.yaml"],
	] as const) {
		const file = path.join(dir, name);
		if (!(await exists(file))) continue;
		const record = await readYaml<CourseRecord>(file);
		const names = await fs.readdir(path.join(dir, "syllabus")).catch(() => [] as string[]);
		return { record, files: parseVersionFiles(names), dir };
	}
	return null;
}

export async function readSyllabus(dir: string, version: VersionFile): Promise<SyllabusRecord> {
	return readYaml<SyllabusRecord>(path.join(dir, "syllabus", version.file));
}

export async function readSchool(root: string, r: Ref): Promise<{ record: SchoolRecord; kind: "subject" | "course" } | null> {
	const base = path.join(root, "data", r.country, "_national", r.owner);
	for (const kind of ["courses", "subjects"] as const) {
		const file = path.join(base, kind, `${r.code}.yaml`);
		if (await exists(file)) return { record: await readYaml<SchoolRecord>(file), kind: kind === "courses" ? "course" : "subject" };
	}
	return null;
}

/** Scan `data/` once. Yields to the event loop every few hundred files. */
export async function buildIndex(root: string, revision: string): Promise<AtlasIndex> {
	const data = path.join(root, "data");
	const index: AtlasIndex = { version: INDEX_VERSION, revision, owners: {}, entries: [] };
	let n = 0;
	const pause = async () => {
		if (++n % 200 === 0) await new Promise((resolve) => setImmediate(resolve));
	};
	const dirs = (dir: string) =>
		fs.readdir(dir, { withFileTypes: true }).then((d) => d.filter((e) => e.isDirectory()).map((e) => e.name).sort(), () => [] as string[]);
	const yamls = (dir: string) =>
		fs.readdir(dir).then((d) => d.filter((f) => f.endsWith(".yaml")).sort(), () => [] as string[]);

	for (const country of await dirs(data)) {
		if (!/^[a-z]{2}$/.test(country)) continue;
		for (const owner of await dirs(path.join(data, country))) {
			if (owner === "_national") continue;
			const instFile = path.join(data, country, owner, "institution.yaml");
			if (!(await exists(instFile))) continue;
			const inst = await readYaml<{ name?: LangMap }>(instFile);
			// The owner's naming rule: the university is "UU" in everything UUAIS shows (2026-12-21).
			const name = `${country}/${owner}` === "se/uu" ? { sv: "UU", en: "UU" } : inst.name ?? { sv: owner };
			index.owners[`${country}/${owner}`] = { name, national: false };
			for (const [sub, file] of [["courses", "course.yaml"], ["programs", "program.yaml"]] as const) {
				for (const code of await dirs(path.join(data, country, owner, sub))) {
					const c = await readYaml<CourseRecord>(path.join(data, country, owner, sub, code, file)).catch(() => null);
					await pause();
					if (!c?.code) continue;
					index.entries.push({
						ref: `${country}/${owner}/${c.code}`,
						kind: c.kind ?? (sub === "courses" ? "course" : "program"),
						code: c.code,
						owner: `${country}/${owner}`,
						title: c.title ?? {},
						...(c.credits ? { credits: c.credits.value, creditSystem: c.credits.system } : {}),
						...(c.cycle ? { cycle: c.cycle } : {}),
						...(c.discontinued ? { discontinued: true } : {}),
						syllabi: c.published_syllabi?.map(p => versionKey(p.valid_from, p.variant)) ?? c.syllabi,
						...(c.offerings?.last_seen ? { lastSeen: c.offerings.last_seen } : {}),
						haystack: fold([c.code, ...Object.values(c.title ?? {})].join(" ")),
					});
				}
			}
		}
		for (const authority of await dirs(path.join(data, country, "_national"))) {
			index.owners[`${country}/${authority}`] = { name: { sv: authorityName(authority) }, national: true };
			for (const [sub, kind] of [["subjects", "school-subject"], ["courses", "school-course"]] as const) {
				const dir = path.join(data, country, "_national", authority, sub);
				for (const file of await yamls(dir)) {
					const s = await readYaml<SchoolRecord>(path.join(dir, file)).catch(() => null);
					await pause();
					if (!s?.code) continue;
					const title = schoolTitle(s);
					index.entries.push({
						ref: `${country}/${authority}/${s.code}`,
						kind,
						code: s.code,
						owner: `${country}/${authority}`,
						title,
						...(s.points ? { credits: s.points, creditSystem: "poäng" } : {}),
						...(s.school_types?.length ? { schoolTypes: s.school_types } : {}),
						...(s.valid?.to ? { validTo: s.valid.to } : {}),
						haystack: fold([s.code, ...Object.values(title), s.subject?.name ?? ""].join(" ")),
					});
				}
			}
		}
	}
	return index;
}

export interface Atlas {
	curricula: ReturnType<typeof curriculumReader>;
	root: string;
	index: AtlasIndex;
}

// One load per process, shared across Next bundles and the Node entry. A failed
// load is not kept, so a later request retries.
interface Loading { root: string; atlas: Promise<Atlas>; done?: Atlas; error?: string }
const shared = globalThis as typeof globalThis & { __uuaisAtlas?: Loading };
export const UNAVAILABLE = "The course data is not available.";

/** The baked-in atlas, loaded on first use (or at startup through atlas() in server.ts). */
export function atlas(): Promise<Atlas> {
	const root = process.env.UUAIS_ATLAS_DIR?.trim();
	if (!root || !path.isAbsolute(root)) return Promise.reject(new Error(UNAVAILABLE));
	const current = shared.__uuaisAtlas;
	if (current?.root === root && !current.error) return current.atlas;
	const entry: Loading = { root, atlas: (async () => {
		const stat = await fs.stat(path.join(root, "data")).catch(() => null);
		if (!stat?.isDirectory()) throw new Error(UNAVAILABLE);
		const index = await buildIndex(root, "hosted");
		const curricula = curriculumReader(readYaml);
		// Warm the reverse links independently of search. Share them across Next bundles.
		void curricula.parents(root, index);
		return { root, index, curricula };
	})() };
	shared.__uuaisAtlas = entry;
	entry.atlas.then(done => { entry.done = done; }, () => { entry.error = UNAVAILABLE; });
	return entry.atlas;
}

/** Without waiting: the loaded atlas, whether it is loading, and the last error. */
export function atlasStatus(): { atlas: Atlas | null; loading: boolean; error: string | null } {
	const root = process.env.UUAIS_ATLAS_DIR?.trim();
	if (!root || !path.isAbsolute(root)) return { atlas: null, loading: false, error: UNAVAILABLE };
	const entry = shared.__uuaisAtlas?.root === root ? shared.__uuaisAtlas : undefined;
	return { atlas: entry?.done ?? null, loading: !!entry && !entry.done && !entry.error, error: entry?.error ?? null };
}
