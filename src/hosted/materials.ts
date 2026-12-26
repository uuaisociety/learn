/**
 * Course materials: the files a student adds for one course, for the tutor to
 * open on demand. Each course has a shelf with its own key and a random id, so
 * one deletion of that key removes everything, and no record names the course.
 * A shelf is never shared: every read goes through the student's own database.
 */
import { randomUUID } from "node:crypto";
import { setImmediate as nextTurn, setTimeout as delay } from "node:timers/promises";
import {
	guessType, isMaterialType, nameType, materialCounts, MAX_MATERIAL_FILES, MAX_NAME, unreadPages, usable,
	type MaterialFile, type MaterialMessage, type MaterialPageView, type MaterialType, type SessionMaterials, type ShelfState, type ShelfSummary,
} from "../../lib/hosted-materials.ts";
import { FormBodyLimitError, readBoundedFormData } from "../../lib/bounded-form-data.ts";
import { MAX_SCAN_PAGES } from "../../lib/hosted-upload.ts";
import { parseRef } from "../../plugins/course-selector/src/atlas.ts";
import { MAX_LEARNER_IMAGE_BYTES } from "../agent/tools/learner-image-dimensions.ts";
import type { ImageSnapshot } from "../core/contracts.ts";
import { emit } from "../core/events.ts";
import { admitted } from "./admission.ts";
import { access, read, write } from "./db.ts";
import { quotaResponse, StorageQuotaExceeded, storageFailure } from "./errors.ts";
import { MATERIALS_DAYS } from "./maintenance.ts";
import { hostedPdf } from "./pdf.ts";
import { policy } from "./policy.ts";
import { tenantState } from "./tenant.ts";
import { readingFailure, transcribe } from "./transcription.ts";
import { withProgress, type OnPage } from "./upload-progress.ts";
import { hostedImage } from "./uploads.ts";

const DAY = 86_400_000;
/** Pages of one file kept as pictures. Beyond this a page is left out. */
const KEEP = { scans: 40, figures: 60 };
const TEXT_PAGE = 5000;

/** Sealed in the student's courses record: which shelf belongs to which course. */
export interface ShelfLink { id?: string; code: string; title: string; permittedAt?: string; askedAt?: string; /** How many shelves this course has had. */ shelves?: number }

interface Shelf {
	version: 1; next: number; files: MaterialFile[];
	/** The type the student chose last. New files get it when their name says nothing. */
	recentType?: MaterialType;
}
interface Page { number: number; text: string; scan?: "unread" | "read"; figure?: true; image?: true; leftOut?: true }
interface Material { pages: Page[] }

const image = (shelf: string, file: string, page: number) => `${shelf}/${file}/${page}`;
const now = () => new Date().toISOString();
export const shelfChanged = () => emit("plugin-message", { pluginId: "course-selector", topic: "changed" });

// ── Storage ──────────────────────────────────────────────────────────────────

export const readShelf = (id: string | undefined) => id ? read<Shelf>("shelf", id) : null;
/** Old lessons link to files by number, so a new shelf never uses an earlier one's numbers. */
export function createShelf(earlier = 0) {
	const id = randomUUID();
	write("shelf", id, { version: 1, next: earlier % 100 * 10_000 + 1, files: [] } satisfies Shelf, { create: true });
	return id;
}
/** Inside the transaction that also forgets the shelf. Call `closeDatabases` after it. */
export function deleteShelf(id: string) {
	access(db => db.prepare("DELETE FROM deks WHERE kind='shelf' AND id=?").run(id));
}
/** Read, change and write in one transaction. Returns null when the shelf is gone or `change` declines. */
function updateShelf<T>(id: string, change: (shelf: Shelf) => T | null): T | null {
	return access(() => {
		const shelf = readShelf(id);
		const result = shelf && change(shelf);
		if (result) write("shelf", id, shelf);
		return result;
	});
}
/** A message in one of the course's sessions keeps its materials for another six months. */
export function touchShelf(id: string) {
	access(db => db.prepare("UPDATE records SET last_activity_at=? WHERE kind='shelf' AND id=?").run(Date.now(), "shelf:" + id));
}
function deletionDate(id: string) {
	const at = access(db => db.prepare("SELECT last_activity_at AS at FROM records WHERE kind='shelf' AND id=?").get("shelf:" + id))?.at;
	const due = Number(at) + MATERIALS_DAYS * DAY;
	return at !== undefined && due - Date.now() < 30 * DAY ? new Date(due).toISOString() : undefined;
}

export function shelfSummary(link: ShelfLink): ShelfSummary | undefined {
	const all = readShelf(link.id)?.files ?? [];
	if (!all.length) return;
	const files = all.filter(usable);
	const unread = all.filter(file => unreadPages(file)).length;
	const deletesAt = deletionDate(link.id!);
	return { title: link.title, files: all.length, summary: materialCounts(files), ...(unread && { unread }), ...(deletesAt && { deletesAt }) };
}
export function sessionMaterials(ref: string, link: ShelfLink): SessionMaterials {
	return { ref, code: link.code, title: link.title, shelf: link.id ?? null,
		files: readShelf(link.id)?.files.filter(usable).length ?? 0, permitted: !!link.permittedAt };
}
export function shelfLink(ref: string, title: string): ShelfLink {
	return { code: parseRef(ref)?.code ?? ref, title };
}

export const readMessages = (id: string) => read<MaterialMessage[]>("material-chat", id) ?? [];
export function saveMessages(id: string, messages: MaterialMessage[]) {
	access(() => {
		if (!readShelf(id)) return;
		write("material-chat", id, messages.slice(-200), { chatId: id });
		touchShelf(id);
	});
}

// ── Pages, for the tutor and the viewer ─────────────────────────────────────

const material = (shelf: string, file: string) => read<Material>("material", shelf + "/" + file);
export const pagePicture = (id: string) => read<Pick<ImageSnapshot, "data" | "mimeType">>("material-image", id);
export function filePages(shelf: string, file: string) {
	const info = readShelf(shelf)?.files.find(f => f.id === file);
	const pages = info && material(shelf, file)?.pages;
	return pages ? { info, pages } : null;
}
export const pictureId = image;

function pageView(shelf: string, file: string, number: number): MaterialPageView | null {
	const found = filePages(shelf, file);
	const page = found?.pages[number - 1];
	if (!page) return null;
	const picture = page.image && pagePicture(image(shelf, file, number));
	return {
		name: found.info.name, page: number, pages: found.pages.length, text: page.text,
		...(picture && { image: `data:${picture.mimeType};base64,${picture.data}` }),
		...(page.scan && { scan: true }), ...(page.scan === "unread" && { unread: true }),
		...(page.figure && { figure: true }), ...(page.leftOut && { leftOut: true }),
	};
}

const fold = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
export interface Hit { file: MaterialFile; page: number; excerpt: string }
/** In memory only: nothing searchable is written to disk. Substrings match,
 * because Swedish compounds hide the word ("gränsvärdesberäkning"). */
export async function searchMaterials(shelf: string, query: string, limit = 6): Promise<Hit[]> {
	const terms = [...new Set(fold(query).match(/[\p{L}\p{N}]{2,}/gu) ?? [])].slice(0, 12);
	const files = readShelf(shelf)?.files ?? [];
	if (!terms.length) return [];
	// Counts only, one file at a time: the server is shared, and a full shelf is a lot of text.
	const found: { file: MaterialFile; number: number; counts: number[] }[] = [];
	const pagesWith = terms.map(() => 0);
	let total = 0;
	for (const file of files) {
		await nextTurn();
		for (const page of material(shelf, file.id)?.pages ?? []) {
			if (!page.text) continue;
			total++;
			const folded = fold(page.text);
			const counts = terms.map(term => {
				let count = 0;
				for (let at = folded.indexOf(term); at >= 0; at = folded.indexOf(term, at + term.length)) count++;
				return count;
			});
			counts.forEach((count, i) => { if (count) pagesWith[i]!++; });
			if (counts.some(Boolean)) found.push({ file, number: page.number, counts });
		}
	}
	const weight = pagesWith.map(pages => Math.log(1 + total / (1 + pages)));
	const best = found.map(({ file, number, counts }) => ({ file, number, score: counts.reduce((sum, count, i) => sum + (count && weight[i]! * (1 + Math.log(count))), 0) }))
		.sort((a, b) => b.score - a.score).slice(0, limit);
	return best.flatMap(({ file, number }) => {
		const page = filePages(shelf, file.id)?.pages[number - 1];
		if (!page) return []; // removed during the search
		const folded = fold(page.text);
		// Folding keeps the length of ordinary letters, close enough to place an excerpt.
		const first = Math.min(...terms.map(term => folded.indexOf(term)).filter(at => at >= 0));
		const start = Math.max(0, first - 200);
		const excerpt = page.text.slice(start, start + 600).trim();
		return [{ file, page: page.number, excerpt: (start ? "…" : "") + excerpt + (start + 600 < page.text.length ? "…" : "") }];
	});
}

// ── Adding files ─────────────────────────────────────────────────────────────

// Reading a PDF is heavy work. When a class adds its folders at the same time,
// files wait their turn, and a lane stays free for files attached in lessons.
// The page tries again when the wait is too long.
const queue = (globalThis as typeof globalThis & { __uuaisReading?: { active: number; waiting: (() => void)[] } }).__uuaisReading ??= { active: 0, waiting: [] };
async function reading<T>(signal: AbortSignal, run: () => Promise<T>): Promise<T> {
	while (queue.active >= 2) {
		let wake!: () => void;
		const turn = new Promise<void>(resolve => { wake = resolve; queue.waiting.push(resolve); });
		try { await Promise.race([turn, delay(30_000, undefined, { signal, ref: false }).then(() => { throw new Error("busy"); })]); }
		finally { queue.waiting = queue.waiting.filter(entry => entry !== wake); }
	}
	queue.active++;
	try { return await run(); }
	finally { queue.active--; queue.waiting.shift()?.(); }
}

/** Text has no pages. Cut it at line breaks into pieces the tutor can open one by one. */
export function textPages(text: string) {
	const pages: string[] = [];
	for (let rest = text.trim(); rest;) {
		let end = rest.length > TEXT_PAGE ? rest.lastIndexOf("\n", TEXT_PAGE) : rest.length;
		if (end < TEXT_PAGE / 2) end = Math.min(rest.length, TEXT_PAGE);
		if (/[\uD800-\uDBFF]/.test(rest[end - 1]!)) end--;
		pages.push(rest.slice(0, end).trim());
		rest = rest.slice(end).trim();
	}
	return pages;
}

export function cleanName(name: string) {
	return (name.split(/[/\\]/).at(-1) ?? "").normalize("NFC").replace(/[\p{C}[\]<>`]/gu, " ").replace(/\s+/g, " ").trim().slice(0, MAX_NAME).trim() || "File";
}

type Added = { pages: Page[]; pictures: Map<number, Pick<ImageSnapshot, "data" | "mimeType">> };
const fail = (error: unknown, status: number) => Response.json({ error }, { status });

async function parse(file: File, bytes: Uint8Array, maxPages: number, signal: AbortSignal, onPage: OnPage): Promise<Added | Response> {
	const pictures: Added["pictures"] = new Map();
	if (file.type === "application/pdf") {
		const pdf = await hostedPdf(bytes, maxPages, signal, KEEP, onPage);
		if (pdf.kind !== "converted") return fail(pdf.kind, pdf.kind === "too-long" ? 413 : 400);
		const pages = pdf.pages.map((page): Page => {
			const { number } = page;
			if ("image" in page && page.image) pictures.set(number, { data: page.image.data, mimeType: page.image.mimeType });
			switch (page.kind) {
				case "text": return { number, text: page.markdown, ...(page.figure && { figure: true }), ...(page.image && { image: true }) };
				case "scan": return { number, text: "", scan: "unread", image: true };
				case "omitted": return { number, text: "", leftOut: true };
				default: return { number, text: "" };
			}
		});
		return { pages, pictures };
	}
	if (/^image\/(?:png|jpe?g|gif|webp|bmp)$/.test(file.type)) {
		if (file.size > MAX_LEARNER_IMAGE_BYTES) return fail("Upload too large", 413);
		const { data, mimeType } = await hostedImage(bytes, signal);
		pictures.set(1, { data, mimeType });
		return { pages: [{ number: 1, text: "", scan: "unread", image: true }], pictures };
	}
	if (["text/plain", "text/markdown"].includes(file.type)) {
		const text = new TextDecoder("utf8", { fatal: true }).decode(bytes).replaceAll("\r\n", "\n");
		if (!text.trim()) return fail("empty", 400);
		if (text.includes("\0")) return fail("Invalid request", 400);
		const pages = textPages(text);
		if (pages.length > maxPages) return fail("too-long", 413);
		return { pages: pages.map((text, i) => ({ number: i + 1, text })), pictures };
	}
	return fail("Unsupported file", 415);
}

async function addFile(request: Request, id: string, permission: Permission) {
	const limits = policy()?.uploads;
	if (!limits) return fail("Unavailable", 503);
	const max = Math.min(limits.maxBytes, 25 * 1024 * 1024);
	return withProgress(request, onPage => admitted(request, max, () => receive(request, id, permission, limits.maxPdfPages, max, onPage)));
}
async function receive(request: Request, id: string, permission: Permission, maxPages: number, max: number, onPage: OnPage) {
	let bytes: Uint8Array | undefined;
	const receiving = AbortSignal.any([request.signal, AbortSignal.timeout(90_000)]);
	let working: AbortSignal | undefined;
	try {
		const form = await readBoundedFormData(request, max + 65_536, receiving);
		const file = form.get("file");
		if (!(file instanceof File) || form.getAll("file").length !== 1) return fail("Invalid request", 400);
		if (form.get("permitted") === "yes") permission.grant();
		if (!permission.granted()) return fail("permission", 403);
		if (!file.size) return fail("empty", 400);
		if (file.size > max) return fail("Upload too large", 413);
		if ((readShelf(id)?.files.length ?? 0) >= MAX_MATERIAL_FILES) return fail("too-many", 409);
		// Cloudflare gives up on an answer after 100 seconds. Say why before that.
		const until = working = AbortSignal.any([request.signal, AbortSignal.timeout(90_000)]);
		const added = await reading(request.signal, async () => {
			onPage();
			bytes = new Uint8Array(await file.arrayBuffer()); // a second copy, so only when it is this file's turn
			return parse(file, bytes, Math.min(300, maxPages), until, onPage);
		});
		if (added instanceof Response) return added;
		request.signal.throwIfAborted();
		const { pages, pictures } = added;
		const scans = pages.filter(page => page.scan).length;
		const leftOut = pages.filter(page => page.leftOut).length;
		const name = cleanName(file.name);
		const saved = access(() => updateShelf(id, shelf => {
			if (shelf.files.length >= MAX_MATERIAL_FILES) return null;
			const entry: MaterialFile = {
				id: "f" + shelf.next++, name, type: nameType(name) ?? shelf.recentType ?? guessType(name, pages[0]?.text), pages: pages.length, addedAt: now(),
				...(scans && { scans: { total: scans, readable: Math.min(scans, MAX_SCAN_PAGES), read: 0, state: "waiting" as const } }),
				...(leftOut && { leftOut }),
			};
			shelf.files.push(entry);
			write("material", id + "/" + entry.id, { pages } satisfies Material, { chatId: id });
			for (const [page, picture] of pictures) write("material-image", image(id, entry.id, page), picture, { chatId: id });
			return entry;
		}));
		if (!saved) return readShelf(id) ? fail("too-many", 409) : fail("Not found", 404);
		shelfChanged();
		return Response.json(saved, { status: 201 });
	} catch (error) {
		if (error instanceof StorageQuotaExceeded) return quotaResponse();
		if (storageFailure(error)) throw error;
		if (error instanceof FormBodyLimitError) return fail("Upload too large", 413);
		if (error instanceof Error && error.message === "busy") return fail("busy", 503);
		if (receiving.aborted || working?.aborted) return fail("timeout", 408);
		return fail("Invalid request", 400);
	} finally { if (bytes?.byteLength) bytes.fill(0); }
}

// ── Changing files ───────────────────────────────────────────────────────────

function changeFile(id: string, file: string, change: { name?: unknown; type?: unknown }) {
	const { name, type } = change;
	if ((name === undefined && type === undefined) || (name !== undefined && (typeof name !== "string" || !name.trim())) || (type !== undefined && !isMaterialType(type)))
		return fail("Invalid request", 400);
	const saved = updateShelf(id, shelf => {
		const entry = shelf.files.find(f => f.id === file);
		if (!entry) return null;
		if (name !== undefined) entry.name = cleanName(name as string);
		if (type !== undefined) entry.type = shelf.recentType = type as MaterialType;
		return entry;
	});
	if (!saved) return fail("Not found", 404);
	shelfChanged();
	return Response.json(saved);
}
/** One type for several files. Files removed in the meantime are passed over. */
function changeTypes(id: string, { ids, type }: { ids?: unknown; type?: unknown }) {
	if (!Array.isArray(ids) || !ids.length || ids.length > MAX_MATERIAL_FILES || !ids.every(file => typeof file === "string") || !isMaterialType(type))
		return fail("Invalid request", 400);
	const saved = updateShelf(id, shelf => {
		const files = shelf.files.filter(file => ids.includes(file.id));
		if (!files.length) return null;
		for (const file of files) file.type = type;
		shelf.recentType = type;
		return shelf.files;
	});
	if (!saved) return fail("Not found", 404);
	shelfChanged();
	return Response.json({ files: saved });
}

function removeFile(id: string, file: string) {
	const removed = access(db => updateShelf(id, shelf => {
		const at = shelf.files.findIndex(f => f.id === file);
		if (at < 0) return null;
		shelf.files.splice(at, 1);
		const prefix = `material-image:${id}/${file}/`;
		db.prepare("DELETE FROM records WHERE key_kind='shelf' AND key_id=? AND (id=? OR substr(id,1,?)=?)")
			.run(id, `material:${id}/${file}`, prefix.length, prefix);
		return true;
	}));
	if (!removed) return fail("Not found", 404);
	shelfChanged();
	return new Response(null, { status: 204 });
}

// Workers take distinct pages and save each one, so a stopped run keeps what it read.
async function runScans(id: string, file: string, signal: AbortSignal) {
	const pending = (filePages(id, file)?.pages ?? []).filter(page => page.scan).slice(0, MAX_SCAN_PAGES).filter(page => page.scan === "unread").map(page => page.number);
	let failure: ReturnType<typeof readingFailure> | undefined;
	// Cloudflare gives up after 100 seconds. Answer with what is read by then; the page asks for the rest.
	const last = Date.now() + 70_000;
	const until = AbortSignal.timeout(90_000);
	let read = 0;
	async function worker() {
		for (let number = pending.shift(); number && !failure && Date.now() < last; number = pending.shift()) {
			try {
				const text = await transcribe(null, () => pagePicture(image(id, file, number!)), AbortSignal.any([signal, until]));
				if (text === null) return;
				const saved = access(() => updateShelf(id, shelf => {
					const entry = shelf.files.find(f => f.id === file);
					const current = material(id, file);
					if (!entry?.scans || !current) return null;
					current.pages[number! - 1] = { ...current.pages[number! - 1]!, text, scan: "read" };
					entry.scans.read++;
					if (!text.trim()) entry.scans.blank = (entry.scans.blank ?? 0) + 1;
					if (entry.scans.read >= entry.scans.readable) entry.scans.state = "read";
					// The name said nothing, so let the first page we could read decide.
					if (number === 1 && entry.type === "other" && !shelf.recentType) entry.type = guessType(entry.name, text);
					write("material", id + "/" + file, current, { chatId: id });
					return entry;
				}));
				if (!saved) return;
				read++;
			} catch (error) {
				if (read && until.aborted && !signal.aborted) return;
				failure ??= readingFailure(error);
			}
		}
	}
	await Promise.all(Array.from({ length: Math.min(3, pending.length) }, worker));
	shelfChanged();
	return failure;
}

async function scans(id: string, file: string, skip: boolean, signal: AbortSignal) {
	const active = tenantState("materialScans", () => new Map<string, ReturnType<typeof runScans>>());
	const key = id + "/" + file;
	if (skip) {
		if (active.has(key)) return fail("busy", 409);
		const saved = updateShelf(id, shelf => {
			const entry = shelf.files.find(f => f.id === file);
			if (!entry?.scans) return null;
			if (entry.scans.state === "waiting") entry.scans.state = "skipped";
			return entry;
		});
		shelfChanged();
		return saved ? Response.json(saved) : fail("Not found", 404);
	}
	if (!readShelf(id)?.files.some(f => f.id === file && f.scans)) return fail("Not found", 404);
	let task = active.get(key);
	if (!task) {
		active.set(key, task = runScans(id, file, signal));
		void task.finally(() => active.delete(key)).catch(() => {});
	}
	const failure = await task;
	const entry = readShelf(id)?.files.find(f => f.id === file);
	return failure ? Response.json({ error: failure.error, file: entry }, { status: failure.status }) : entry ? Response.json(entry) : fail("Not found", 404);
}

// ── HTTP: /api/hosted/materials/<shelf>/… ────────────────────────────────────

interface Permission { granted: () => boolean; grant: () => void }

export function shelfState(ref: string, link: ShelfLink): ShelfState | null {
	const shelf = readShelf(link.id);
	if (!shelf) return null;
	const deletesAt = deletionDate(link.id!);
	return {
		id: link.id!, ref, code: link.code, title: link.title, permitted: !!link.permittedAt,
		files: shelf.files, messages: readMessages(link.id!), ...(deletesAt && { deletesAt }),
	};
}

/** Files and pages of one shelf. The caller has checked that the shelf is this student's. */
export async function fileRequest(request: Request, id: string, path: string[], permission: Permission, body: () => Promise<unknown>): Promise<Response> {
	const [resource, file, action, page] = path;
	const { method } = request;
	if (resource === "files" && !file && method === "POST") return addFile(request, id, permission);
	if (resource === "files" && !file && method === "PATCH") return changeTypes(id, (await body() ?? {}) as Record<string, unknown>);
	if (resource !== "files" || !file || !/^f\d{1,6}$/.test(file)) return fail("Not found", 404);
	if (!action) {
		if (method === "DELETE") return removeFile(id, file);
		if (method === "PATCH") return changeFile(id, file, (await body() ?? {}) as Record<string, unknown>);
	}
	if (action === "pages" && method === "GET" && /^\d{1,4}$/.test(page ?? "")) {
		const view = pageView(id, file, Number(page));
		return view ? Response.json(view) : fail("Not found", 404);
	}
	if ((action === "read" || action === "skip") && !page && method === "POST") return scans(id, file, action === "skip", request.signal);
	return fail("Not found", 404);
}

// ── Export ───────────────────────────────────────────────────────────────────

const safe = (text: string) => text.normalize("NFC").replace(/[^\p{L}\p{N} ._-]+/gu, "_").replace(/^\.+/, "_").slice(0, 120);
export function* exportShelf(link: ShelfLink): Generator<[string, string | Uint8Array]> {
	const shelf = readShelf(link.id);
	if (!shelf) return;
	const root = `course-materials/${safe(link.code)}/`;
	yield [root + "files.json", JSON.stringify(shelf.files, null, "\t")];
	const messages = readMessages(link.id!);
	if (messages.length) yield [root + "conversation.json", JSON.stringify(messages, null, "\t")];
	for (const file of shelf.files) {
		const pages = material(link.id!, file.id)?.pages ?? [];
		const base = root + file.id + "-" + safe(file.name);
		yield [base + ".md", pages.map(page => `--- Page ${page.number} ---\n\n${page.text}`).join("\n\n")];
		for (const page of pages) {
			const picture = page.image && pagePicture(image(link.id!, file.id, page.number));
			if (picture) yield [`${base}-page-${page.number}.${picture.mimeType === "image/png" ? "png" : "jpg"}`, Buffer.from(picture.data, "base64")];
		}
	}
}
