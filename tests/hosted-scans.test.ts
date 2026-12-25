import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { unzipSync, strFromU8 } from "fflate";
import { hostedError } from "../lib/hosted-errors.ts";
import type { PdfUpload } from "../src/hosted/pdf.ts";
import { tinyPdf } from "./helpers/tiny-pdf.ts";

const root = mkdtempSync(join(tmpdir(), "scans-"));
const appKey = randomBytes(32);
Object.assign(process.env, {
	UUAIS_HOSTED: "1", UUAIS_DATA_DIR: root, LH_DATA_DIR: join(root, "legacy"), LH_AUTH_FILE: join(root, "auth.json"),
	UUAIS_GATEWAY_INTERNAL_URL: "http://gateway.invalid", UUAIS_APP_HMAC_SECRET: appKey.toString("base64url"),
});
delete process.env.UUAIS_UPLOAD_QUOTA_BYTES;
Object.assign(globalThis, { __uuaisPolicy: {
	uploads: { maxBytes: 100_000, maxPdfPages: 300 }, sessions: { expireDays: 30, warnFromDay: 23 },
	models: { vision: { id: "test/vision", effort: "medium" } }, allowlist: ["test/vision"],
} });
const { lease } = await import("../src/hosted/tenant.ts");
const { access, closeDatabases, ids, read, shred } = await import("../src/hosted/db.ts");
const { student, exportZip } = await import("../src/hosted/student.ts");
const { hostedPdf } = await import("../src/hosted/pdf.ts");
const { attachUpload } = await import("../src/hosted/uploads.ts");
const { chatStore } = await import("../src/store/chats.ts");
const alice = lease("alice", randomBytes(32), 120_000);
const bob = lease("bob", randomBytes(32), 120_000);
const original = globalThis.fetch;
after(() => {
	globalThis.fetch = original;
	alice.release();
	bob.release();
	closeDatabases();
	rmSync(root, { recursive: true, force: true });
});

const calls: { headers: Headers; body: string }[] = [];
const events: string[] = [];
let respond: (index: number) => Promise<Response>;
let active = 0, peak = 0;
globalThis.fetch = async (url, init) => {
	const request = new Request(url, init);
	const body = await request.text();
	if (request.url === "http://gateway.invalid/internal/events") {
		events.push(body);
		return Response.json({});
	}
	assert.equal(request.url, "http://gateway.invalid/ai/v1/chat/completions");
	const index = calls.push({ headers: request.headers, body }) - 1;
	peak = Math.max(peak, ++active);
	try { return await respond(index); }
	finally { active--; }
};

function reply(content: string) {
	const chunks = [content, null].map(text => {
		const choices = [{ index: 0, delta: text ? { role: "assistant", content: text } : {}, finish_reason: text ? null : "stop" }];
		return "data: " + JSON.stringify({ id: "reply", object: "chat.completion.chunk", model: "test/vision", choices }) + "\n\n";
	});
	return new Response(chunks.join("") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
}

function gatewayError(status: number, code: string) {
	return Response.json({ error: { code, message: "private provider detail" } }, { status });
}

const path = (chat: string) => "/api/hosted/sessions/" + chat + "/uploads";
function upload(chat: string, bytes: Uint8Array<ArrayBuffer>, type = "application/pdf") {
	const form = new FormData();
	form.set("file", new File([bytes], "private.pdf", { type }));
	return student(new Request("http://app", { method: "POST", body: form }), path(chat));
}
function action(chat: string, id: string, op = "transcribe") {
	return student(new Request("http://app", { method: op ? "POST" : "GET" }), path(chat) + "/" + id + (op ? "/" + op : ""));
}
const attach = (chat: string, uploadId: string) => attachUpload(chat, { type: "text", text: "Read this", uploadId });
const record = (id: string) => read<PdfUpload>("upload", id)!;
const runs = [{ text: "Example", x: 45, y: 120 }];

test("mixed PDF waits, exports sealed scans, marks raster and vector figures, and skips only scans", () => alice.run(async () => {
	const chat = chatStore.createChat("Mixed").id;
	const bar = (x: number) => ({ x, y: 40, width: 30, height: 40, rgb: [0, 0, 0] as [number, number, number] });
	const rule = { x: 20, y: 90, width: 50, height: 1, rgb: [0, 0, 0] as [number, number, number] };
	const pdf = tinyPdf([{ runs, image: true }, { image: "inline" }, {}, { runs, rects: [20, 60, 100, 140].map(bar) }, { runs, rects: [rule] }]);
	const response = await upload(chat, pdf);
	assert.equal(response.status, 201);
	const body = await response.json();
	const { id, scannedPages, textPages, pagesLeftOut, scanNumbers } = body;
	assert.deepEqual({ scannedPages, textPages, pagesLeftOut, scanNumbers }, { scannedPages: 1, textPages: 3, pagesLeftOut: 0, scanNumbers: [2] });
	assert.equal(body.reading, undefined);
	assert.equal((await (await action(chat, id, "")).json()).reading, undefined);
	const pages = record(id).reading!;
	assert.deepEqual(pages.map(page => page.kind), ["text", "scan", "empty", "text", "text"]);
	const scan = pages[1]!;
	assert.ok(scan.kind === "scan");
	assert.equal(scan.image.height, 1600);
	assert.ok(!("path" in scan.image));
	assert.equal(attach(chat, id), null);
	assert.equal(calls.length, 0);
	assert.doesNotMatch(events.join(""), /private|Example|image\/png/);
	const archive = unzipSync(Buffer.concat([...exportZip()]));
	assert.deepEqual(JSON.parse(strFromU8(archive["uploads/" + id + ".json"]!)).reading, pages);
	const other = chatStore.createChat("Other").id;
	for (const op of ["", "transcribe", "skip"]) {
		assert.equal((await action(other, id, op)).status, 404);
		await bob.run(async () => {
			assert.equal((await action(chat, id, op)).status, 404);
			assert.equal((await action(chatStore.createChat("Bob").id, id, op)).status, 404);
		});
	}
	assert.equal((await action(chat, id, "skip")).status, 200);
	assert.equal((await action(chat, id, "skip")).status, 200);
	const saved = record(id);
	assert.equal(saved.reading, undefined);
	assert.equal(saved.pages, 3);
	assert.equal(saved.markdown?.match(/\[Figure on this page, not shown\]/g)?.length, 2);
	assert.match(saved.markdown!, /Page 4 ---[^]*Figure on this page[^]*Page 5 ---/);
	assert.match(attach(chat, id)!.text, /Page 1 ---.*Page 4 ---.*Page 5 ---/);
	assert.doesNotMatch(attach(chat, id)!.text, /Page 2|Page 3/);
	assert.equal(calls.length, 0);
}));

test("password, damage, blank, page and type limits are distinct and abort is preserved", () => alice.run(async () => {
	const chat = chatStore.createChat("Errors").id;
	// A PDF Standard security handler with non-empty user password credentials.
	const trailer = Buffer.from(tinyPdf([{}])).toString("latin1").replace("/Root 1 0 R >>",
		"/Root 1 0 R /ID [<0123456789abcdef><0123456789abcdef>] /Encrypt << /Filter /Standard /V 1 /R 2 /P -4 /O <" + "ab".repeat(32) + "> /U <" + "cd".repeat(32) + "> >> >>");
	for (const [bytes, error, status] of [
		[Uint8Array.from(Buffer.from(trailer, "latin1")), "password", 400],
		[new TextEncoder().encode("definitely not a PDF"), "damaged", 400],
		[tinyPdf([{}, {}]), "blank", 400],
		[tinyPdf(Array.from({ length: 301 }, () => ({}))), "too-long", 413],
	] as const) {
		const response = await upload(chat, bytes);
		assert.equal(response.status, status);
		assert.equal((await response.json()).error, error);
	}
	assert.equal((await upload(chat, tinyPdf([{}]), "application/zip")).status, 415);
	assert.equal((await upload(chat, new Uint8Array(100_001))).status, 413);
	assert.deepEqual(ids("upload", chat), []);
	const reason = new Error("cancel");
	await assert.rejects(hostedPdf(tinyPdf([{ image: true }]), 300, AbortSignal.abort(reason)), reason);
}));

test("all scans count toward quota, stop at 20, and are released on skip or session deletion", () => alice.run(async () => {
	const chat = chatStore.createChat("Quota").id;
	process.env.UUAIS_UPLOAD_QUOTA_BYTES = "50";
	try {
		const denied = await upload(chat, tinyPdf([{ image: true }]));
		assert.equal(denied.status, 413);
		assert.equal((await denied.json()).error.code, "uuais_quota_storage");
		assert.deepEqual(ids("upload", chat), []);
	} finally { delete process.env.UUAIS_UPLOAD_QUOTA_BYTES; }
	const response = await upload(chat, tinyPdf(Array.from({ length: 21 }, () => ({ image: true }))));
	const { id, scannedPages, textPages, pagesLeftOut } = await response.json();
	assert.deepEqual([scannedPages, textPages, pagesLeftOut], [21, 0, 1]);
	const pages = record(id).reading!;
	assert.equal(pages.filter(p => p.kind === "scan").length, 20);
	assert.deepEqual(pages.at(-1), { number: 21, kind: "omitted" });
	assert.equal((await action(chat, id, "skip")).status, 200);
	assert.equal(record(id), null);
	const another = await (await upload(chat, tinyPdf([{ image: "mask" }]))).json();
	access(db => shred(db, chat));
	assert.equal(record(another.id), null);
	assert.equal(calls.length, 0);
}));

test("vision gateway is opt-in, signed, reasoning off, bounded, and resumes only missing scans in order", () => alice.run(async () => {
	const chat = chatStore.createChat("Retry").id;
	const { id } = await (await upload(chat, tinyPdf([{ image: true }, { runs }, { image: "inline" }, { image: "mask" }, { image: true }]))).json();
	assert.equal(calls.length, 0);
	respond = async index => {
		await delay(index === 1 ? 5 : 45);
		return index === 1 ? gatewayError(429, "uuais_quota") : reply("Answer " + index);
	};
	const [first, duplicate] = await Promise.all([action(chat, id), action(chat, id)]);
	assert.equal(first.status, 429);
	const result = await first.json();
	assert.deepEqual(await duplicate.json(), result);
	assert.equal(result.completed, 2);
	assert.match(hostedError(result.error).message, /allowance/);
	assert.doesNotMatch(result.error, /private/);
	assert.equal(calls.length, 3);
	assert.equal(peak, 3);
	assert.equal(attach(chat, id), null);
	assert.deepEqual(record(id).reading?.map(p => p.kind), ["transcribed", "text", "scan", "transcribed", "scan"]);
	for (const { body, headers } of calls) {
		const [version, payload, signature] = headers.get("x-uuais-app-auth")!.split(".");
		assert.equal(signature, createHmac("sha256", appKey).update(version + "." + payload).digest("base64url"));
		const fields = JSON.parse(Buffer.from(payload!, "base64url").toString());
		assert.deepEqual([fields.role, fields.uid, fields.chatId], ["vision", "alice", chat]);
		assert.equal(headers.get("authorization"), "Bearer app");
		const request = JSON.parse(body);
		assert.equal(request.model, "test/vision");
		assert.deepEqual(request.reasoning, { enabled: false });
		assert.equal(request.reasoning_effort, undefined);
		assert.match(body, /Transcribe this page exactly as Markdown/);
		assert.match(body, /data:image\/png;base64/);
		assert.doesNotMatch(body, /private.pdf|Example/);
	}
	respond = async index => reply("Answer " + index);
	assert.equal((await action(chat, id)).status, 200);
	assert.equal((await action(chat, id)).status, 200);
	assert.equal(calls.length, 5);
	assert.equal(record(id).reading, undefined);
	assert.match(attach(chat, id)!.text, /Page 1 \(scanned\) ---.*Answer 0.*Page 2 ---.*Example.*Page 3 \(scanned\) ---.*Answer 3.*Page 4 \(scanned\) ---.*Answer 2.*Page 5 \(scanned\) ---.*Answer 4/);
}));

test("gateway lock and upstream errors stay safe and retryable", () => alice.run(async () => {
	const chat = chatStore.createChat("Locked").id;
	const { id } = await (await upload(chat, tinyPdf([{ image: true }]))).json();
	for (const [status, code, message] of [[423, "uuais_locked", /Unlock/], [502, "uuais_upstream_unreachable", /AI service/]] as const) {
		respond = async () => gatewayError(status, code);
		const response = await action(chat, id);
		assert.equal(response.status, status);
		const body = await response.json();
		assert.equal(body.error, code);
		assert.match(hostedError(body.error).message, message);
		assert.equal(attach(chat, id), null);
	}
	respond = async () => reply("Final");
	assert.equal((await action(chat, id)).status, 200);
	assert.match(attach(chat, id)!.text, /Final/);
}));

test("deleting a session during transcription prevents later writes and further calls", () => alice.run(async () => {
	const chat = chatStore.createChat("Delete").id;
	const { id } = await (await upload(chat, tinyPdf(Array.from({ length: 4 }, () => ({ image: true }))))).json();
	const started = Promise.withResolvers<void>();
	const finish = Promise.withResolvers<void>();
	const before = calls.length;
	respond = async () => {
		started.resolve();
		await finish.promise;
		return reply("Late result");
	};
	const job = action(chat, id);
	await started.promise;
	access(db => shred(db, chat));
	finish.resolve();
	assert.equal((await job).status, 404);
	assert.ok(calls.length - before <= 3);
	assert.equal(record(id), null);
}));

test("a file that takes too long is stopped, and the next one is read as usual", async () => {
	const file = () => tinyPdf([{ image: true }]);
	assert.equal((await hostedPdf(file(), 5, AbortSignal.timeout(30_000))).kind, "converted");
	const cut = new AbortController();
	const slow = hostedPdf(tinyPdf(Array.from({ length: 200 }, () => ({ image: true }))), 300, cut.signal);
	setTimeout(() => cut.abort(new Error("too slow")), 5);
	await assert.rejects(slow, /too slow/);
	// More files than lanes, on fresh and reused threads.
	const many = await Promise.all(Array.from({ length: 7 }, () => hostedPdf(file(), 5, AbortSignal.timeout(30_000))));
	assert.deepEqual(many.map(result => result.kind), Array(7).fill("converted"));
});
