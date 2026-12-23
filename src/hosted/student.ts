import { studentStringify } from "../../lib/hosted-presentation.ts";
import { randomUUID } from "node:crypto";
import { Zip, ZipPassThrough, strToU8 } from "fflate";
import { FormBodyLimitError, readBoundedFormData } from "../../lib/bounded-form-data.ts";
import { convertPdf } from "../agent/subagents/pdf-ops.ts";
import { joinPages } from "../agent/subagents/pdf-markdown.ts";
import { readBoundedJson } from "../server/custom-provider-body.ts";
import { hostedImage } from "./uploads.ts";
import { MAX_LEARNER_IMAGE_BYTES } from "../agent/tools/learner-image-dimensions.ts";
import { CURRENT_GRAPH_FORMAT_VERSION } from "../core/contracts/graph.ts";
import { sessionMarkdown } from "../core/session-markdown.ts";
import { emit } from "../core/events.ts";
import { chatStore } from "../store/chats.ts";
import { coursesRequest, readCourses } from "./courses.ts";
import { access, ids, read, snapshot, write } from "./db.ts";
import { quotaResponse, StorageQuotaExceeded, storageFailure } from "./errors.ts";
import { stream } from "./maintenance.ts";
import { claimFeedbackPrompt, feedbackRequest, openedSession } from "./feedback.ts";
import { metric, policy, preferences } from "./policy.ts";
import { studyActivity } from "./study-sitting.ts";
import { sessionInfo } from "./stores.ts";
import { currentUid } from "./tenant.ts";

function* files(): Generator<[string, string]> {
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
	yield ["courses.json", JSON.stringify(readCourses())];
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
		for (const [path, text] of snapshot(files())) {
			const entry = new ZipPassThrough(path);
			zip.add(entry);
			entry.push(strToU8(text), true);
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
	const signal = AbortSignal.any([request.signal, AbortSignal.timeout(90_000)]);
	let bytes: Uint8Array | undefined;
	try {
		const form = await readBoundedFormData(request, max + 65_536, signal);
		const file = form.get("file");
		if (!(file instanceof File) || form.getAll("file").length !== 1 || !file.size) return failure(400);
		if (file.size > max) return failure(413);
		bytes = new Uint8Array(await file.arrayBuffer());
		const id = randomUUID();
		const info = { id, chatId, name: file.name, untrusted: true };
		let result;
		let image: Awaited<ReturnType<typeof hostedImage>> | undefined;
		if (file.type === "application/pdf") {
			const pdf = await convertPdf(bytes, Math.min(300, limits.maxPdfPages), { signal });
			if (pdf.kind === "too-long") return failure(413);
			if (pdf.kind !== "converted") return failure(400);
			const markdown = joinPages(pdf.pages);
			if (!markdown.trim()) return failure(400);
			result = { ...info, markdown, pages: pdf.pages.length };
		} else if (file.type.startsWith("image/")) {
			if (file.size > MAX_LEARNER_IMAGE_BYTES) return failure(413);
			image = await hostedImage(bytes, signal);
			result = { ...info, snapshotId: image.snapshotId };
		} else if (["text/plain", "text/markdown"].includes(file.type)) {
			const markdown = new TextDecoder("utf8", { fatal: true }).decode(bytes).replaceAll("\r\n", "\n");
			if (!markdown.trim() || markdown.includes("\0")) return failure(400);
			result = { ...info, markdown };
		} else return failure(415);
		if (!sessionInfo(chatId)) return failure(404);
		access(() => {
			if (image) chatStore.saveImageSnapshot(chatId, image.snapshotId, image);
			write("upload", id, result, { chatId });
			studyActivity();
		});
		metric("upload_parsed", currentUid(), chatId);
		return Response.json(result, { status: 201 });
	} catch (error) {
		if (error instanceof StorageQuotaExceeded) return quotaResponse();
		if (storageFailure(error)) throw error;
		return failure(error instanceof FormBodyLimitError ? 413 : 400);
	} finally { if (bytes?.byteLength) bytes.fill(0); }
}

export async function student(request: Request, path: string) {
	if (path === "/api/hosted/export" && request.method === "GET") {
		metric("export", currentUid());
		return stream(exportZip(), "application/zip", "learnharness.zip");
	}
	if (path === "/api/hosted/feedback") return feedbackRequest(request);
	const courses = /^\/api\/hosted\/courses\/([A-Za-z]+)$/.exec(path);
	if (courses) return coursesRequest(request, courses[1]!);
	const match = /^\/api\/hosted\/sessions\/([a-zA-Z0-9_-]+)\/(pin|uploads|open|feedback-prompt)(?:\/([a-f0-9-]+))?$/.exec(path);
	if (!match) return failure(404);
	const chatId = match[1]!;
	if (!match[3] && request.method === "POST") {
		if (match[2] === "open") return openedSession(request, chatId);
		if (match[2] === "feedback-prompt") return claimFeedbackPrompt(request, chatId);
	}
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
		if (match[3] && request.method === "GET") {
			const entry = read<{ chatId: string }>("upload", match[3]);
			if (entry?.chatId === chatId) return Response.json(entry);
		}
	}
	return failure(404);
}
