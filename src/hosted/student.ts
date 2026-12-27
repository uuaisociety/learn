import { studentStringify } from "../../lib/hosted-presentation.ts";
import { randomUUID } from "node:crypto";
import { Zip, ZipPassThrough, strToU8 } from "fflate";
import { FormBodyLimitError, readBoundedFormData } from "../../lib/bounded-form-data.ts";
import { hostedPdf, pageMarkdown, type HostedPage } from "./pdf.ts";
import { resolveScans } from "./transcription.ts";
import { withProgress, type OnPage } from "./upload-progress.ts";
import { readBoundedJson } from "../server/custom-provider-body.ts";
import { hostedImage } from "./uploads.ts";
import { MAX_LEARNER_IMAGE_BYTES } from "../agent/tools/learner-image-dimensions.ts";
import { CURRENT_GRAPH_FORMAT_VERSION } from "../core/contracts/graph.ts";
import { sessionMarkdown } from "../core/session-markdown.ts";
import { emit } from "../core/events.ts";
import { chatStore } from "../store/chats.ts";
import { coursesRequest, materialsRequest, readCourses } from "./courses.ts";
import { exportShelf } from "./materials.ts";
import { admitted } from "./admission.ts";
import { debugRequest } from "./debug-api.ts";
import { access, ids, read, snapshot, write } from "./db.ts";
import { quotaResponse, StorageQuotaExceeded, storageFailure } from "./errors.ts";
import { stream } from "./maintenance.ts";
import { feedbackRequest, openedSession } from "./feedback.ts";
import { metric, policy, preferences } from "./policy.ts";
import { sessionInfo } from "./stores.ts";
import { currentUid } from "./tenant.ts";

function* files(): Generator<[string, string | Uint8Array]> {
	yield ["README.txt", "LearnHarness export. These files contain your private learning history in plain text. Keep them safe.\nTo restore sessions and the knowledge map, quit LearnHarness and copy desktop/data into a fresh desktop profile. Back up existing data first. Do not merge directories. Configure your own model provider after opening the app.\n"];
	for (const id of ids("chat")) {
		const chat = chatStore.getChat(id);
		if (!chat) continue;
		const json = studentStringify(chat);
		yield ["sessions/" + id + ".json", json];
		yield ["desktop/data/chats/" + id + ".json", json];
		yield ["sessions/" + id + ".md", sessionMarkdown(chat.messages, {
			title: chat.title, anchors: false, learnerRecord: true, createdAt: chat.createdAt,
		})];
	}
	// Preserve the contract's original JSON files alongside the desktop layout.
	const graph = "desktop/data/graph/";
	yield [graph + "format.json", JSON.stringify({ version: CURRENT_GRAPH_FORMAT_VERSION })];
	for (const id of ["nodes", "chains", "coverage", "checkpoints"]) {
		const rows = read<unknown[]>("graph", id) ?? [];
		yield ["graph/" + id + ".json", JSON.stringify(rows)];
		yield [graph + (id === "checkpoints" ? "sessions" : id) + ".jsonl", rows.map(row => JSON.stringify(row) + "\n").join("")];
	}
	const positions = read("graph", "positions") ?? {};
	yield ["graph/positions.json", JSON.stringify(positions)];
	yield [graph + "positions.json", JSON.stringify({ positions, updatedAt: new Date().toISOString() })];
	const sources = read<{ id: string }[]>("graph", "sources") ?? [];
	yield ["graph/sources.json", studentStringify(sources)];
	yield [graph + "sources.json", studentStringify(Object.fromEntries(sources.map(source => [source.id, source])))];
	for (const [id, file] of Object.entries({ organization: "source-organization", render: "render-settings" })) {
		const value = read("graph", id);
		yield ["graph/" + id + ".json", JSON.stringify(value ?? {})];
		if (value) yield [graph + file + ".json", JSON.stringify(value)];
	}
	for (const kind of ["theme", "upload"] as const) {
		for (const id of ids(kind)) yield [kind + "s/" + id + ".json", JSON.stringify(read(kind, id))];
	}
	yield ["settings.json", JSON.stringify(preferences(read("settings", "0") ?? { version: 1 }))];
	const courses = readCourses();
	yield ["courses.json", JSON.stringify(courses)];
	for (const link of Object.values(courses.materials ?? {})) yield* exportShelf(link);
}

// fflate's pass-through entries let Node backpressure limit buffering to a
// single record plus the central directory. Never stage a plaintext archive.
export function* exportZip() {
	const output: Uint8Array[] = [];
	const zip = new Zip((error, chunk) => {
		if (error) throw error;
		output.push(chunk);
	});
	try {
		for (const [path, content] of snapshot(files())) {
			const entry = new ZipPassThrough(path);
			zip.add(entry);
			entry.push(typeof content === "string" ? strToU8(content) : content, true);
			yield* output.splice(0);
		}
		zip.end();
		yield* output;
	} finally { zip.terminate(); }
}

function failure(status: number) {
	return Response.json({ error: status === 404 ? "Not found" : status === 413 ? "Upload too large" : "Invalid request" }, { status });
}

async function upload(request: Request, chatId: string) {
	const limits = policy()?.uploads;
	if (!limits) return failure(503);
	const max = Math.min(limits.maxBytes, 25 * 1024 * 1024);
	return withProgress(request, onPage => admitted(request, max, () => receive(request, chatId, limits, max, onPage)));
}
async function receive(request: Request, chatId: string, limits: NonNullable<ReturnType<typeof policy>>["uploads"], max: number, onPage: OnPage) {
	const signal = AbortSignal.any([request.signal, AbortSignal.timeout(90_000)]);
	let bytes: Uint8Array | undefined;
	try {
		const form = await readBoundedFormData(request, max + 65_536, signal);
		const file = form.get("file");
		if (!(file instanceof File) || form.getAll("file").length !== 1) return failure(400);
		if (!file.size) return Response.json({ error: "empty" }, { status: 400 });
		if (file.size > max) return failure(413);
		bytes = new Uint8Array(await file.arrayBuffer());
		const id = randomUUID();
		const info = { id, chatId, name: file.name, untrusted: true };
		let result;
		let reading: HostedPage[] | undefined;
		let image: Awaited<ReturnType<typeof hostedImage>> | undefined;
		if (file.type === "application/pdf") {
			const pdf = await hostedPdf(bytes, Math.min(300, limits.maxPdfPages), signal, undefined, onPage);
			if (pdf.kind !== "converted") return Response.json({ error: pdf.kind }, { status: pdf.kind === "too-long" ? 413 : 400 });
			if (pdf.summary.scannedPages) reading = pdf.pages;
			result = { ...info, pages: pdf.pages.length, ...pdf.summary, ...(!reading && { markdown: pageMarkdown(pdf.pages) }) };
		} else if (["image/png", "image/jpeg", "image/jpg", "image/gif", "image/webp", "image/bmp"].includes(file.type)) {
			if (file.size > MAX_LEARNER_IMAGE_BYTES) return failure(413);
			image = await hostedImage(bytes, signal);
			result = { ...info, snapshotId: image.snapshotId };
		} else if (["text/plain", "text/markdown"].includes(file.type)) {
			const markdown = new TextDecoder("utf8", { fatal: true }).decode(bytes).replaceAll("\r\n", "\n");
			if (!markdown.trim()) return Response.json({ error: "empty" }, { status: 400 });
			if (markdown.includes("\0")) return failure(400);
			result = { ...info, markdown };
		} else return failure(415);
		signal.throwIfAborted();
		if (!sessionInfo(chatId)) return failure(404);
		access(() => {
			if (image) chatStore.saveImageSnapshot(chatId, image.snapshotId, image);
			write("upload", id, reading ? { ...result, reading } : result, { chatId });
		});
		metric("upload_parsed", currentUid(), chatId);
		return Response.json(result, { status: 201 });
	} catch (error) {
		if (error instanceof StorageQuotaExceeded) return quotaResponse();
		if (storageFailure(error)) throw error;
		if (signal.aborted) return Response.json({ error: "timeout" }, { status: 408 });
		return failure(error instanceof FormBodyLimitError ? 413 : 400);
	} finally { if (bytes?.byteLength) bytes.fill(0); }
}

export async function student(request: Request, path: string) {
	if (path === "/api/hosted/export" && request.method === "GET") {
		metric("export", currentUid());
		return stream(exportZip(), "application/zip", "learnharness.zip");
	}
	if (path === "/api/hosted/feedback") return feedbackRequest(request);
	const debug = /^\/api\/hosted\/debug((?:\/[A-Za-z0-9_-]+){1,3})$/.exec(path);
	if (debug) return debugRequest(request, debug[1]!.split("/").slice(1));
	const courses = /^\/api\/hosted\/courses\/([A-Za-z]+)$/.exec(path);
	if (courses) return coursesRequest(request, courses[1]!);
	const materials = /^\/api\/hosted\/materials\/([a-f0-9-]{36})((?:\/[a-z0-9]+){0,4})$/.exec(path);
	if (materials) return materialsRequest(request, materials[1]!, materials[2]!.split("/").slice(1));
	const match = /^\/api\/hosted\/sessions\/([a-zA-Z0-9_-]+)\/(pin|uploads|open)(?:\/([a-f0-9-]+)(?:\/(transcribe|skip))?)?$/.exec(path);
	if (!match) return failure(404);
	const chatId = match[1]!;
	if (match[2] === "open" && !match[3] && request.method === "POST") return openedSession(request, chatId);
	if (!sessionInfo(chatId)) return failure(404);
	if (match[2] === "pin" && !match[3] && request.method === "PUT") {
		const body = await readBoundedJson(request, 1024).catch(() => null);
		if (!body || typeof body !== "object" || !("pinned" in body) || typeof body.pinned !== "boolean") return failure(400);
		access(db => db.prepare("UPDATE records SET pinned=? WHERE kind='chat' AND id=?").run(Number(body.pinned), "chat:" + chatId));
		emit("chats-changed", {});
		return Response.json(sessionInfo(chatId));
	}
	if (match[2] === "uploads") {
		if (!match[3] && request.method === "POST") return upload(request, chatId);
		if (match[3] && match[4] && request.method === "POST") {
			const { status, ...body } = await resolveScans(chatId, match[3], match[4] === "skip", request.signal);
			return Response.json(body, { status });
		}
		if (match[3] && !match[4] && request.method === "GET") {
			const entry = read<{ chatId: string; reading?: HostedPage[] }>("upload", match[3]);
			if (entry?.chatId === chatId) {
				delete entry.reading;
				return Response.json(entry);
			}
		}
	}
	return failure(404);
}
