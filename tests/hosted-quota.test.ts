import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { createCanvas } from "@napi-rs/canvas";
import { newUserMessage } from "../src/core/native-messages.ts";

const root = mkdtempSync(join(tmpdir(), "quota-"));
Object.assign(process.env, { UUAIS_HOSTED: "1", UUAIS_DATA_DIR: root, LH_DATA_DIR: join(root, "legacy") });
delete process.env.UUAIS_UPLOAD_QUOTA_BYTES;
const { lease } = await import("../src/hosted/tenant.ts");
const { access, closeDatabases, ids, shred, write } = await import("../src/hosted/db.ts");
const { checkVolume, internal } = await import("../src/hosted/maintenance.ts");
const { storageQuota } = await import("../src/hosted/quota.ts");
const { student } = await import("../src/hosted/student.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { StorageQuotaExceeded } = await import("../src/hosted/errors.ts");
Object.assign(globalThis, { __uuaisPolicy: { uploads: { maxBytes: 4096 }, sessions: { expireDays: 30, warnFromDay: 23 } } });
const alice = lease("alice", randomBytes(32), 30_000);
const bob = lease("bob", randomBytes(32), 30_000);
after(() => {
	alice.release();
	bob.release();
	closeDatabases();
	rmSync(root, { recursive: true, force: true });
});

function upload(id: string, value: string | Uint8Array<ArrayBuffer>) {
	const form = new FormData();
	form.set("file", new File([value], "private", { type: typeof value === "string" ? "text/plain" : "image/png" }));
	return student(new Request("http://app", { method: "POST", body: form }), "/api/hosted/sessions/" + id + "/uploads");
}

test("derived quota spans sessions, backfills old records and releases on shred", async () => {
	assert.equal(storageQuota(), 200 * 1024 * 1024);
	process.env.UUAIS_UPLOAD_QUOTA_BYTES = "5";
	await alice.run(async () => {
		const first = chatStore.createChat("private").id;
		const other = chatStore.createChat("private").id;
		assert.equal((await upload(first, "å\r\n")).status, 201);
		access(db => db.exec("DROP TABLE attachment_sizes")); // pre-quota database
		const attempts = await Promise.all([upload(other, "aa"), upload(first, "bb")]);
		assert.deepEqual(attempts.map(r => r.status).sort(), [201, 413]);
		assert.equal((await attempts.find(r => r.status === 413)!.json()).error.code, "uuais_quota_storage");
		assert.equal(ids("upload").length, 2);
		assert.throws(() => write("upload", "extra", { markdown: "x" }, { chatId: other }), StorageQuotaExceeded);
		const image = Uint8Array.from(createCanvas(10, 10).toBuffer("image/png"));
		const response = await upload(other, image);
		assert.equal((await response.json()).error.code, "uuais_quota_storage");
		assert.equal(chatStore.getChat(other)?.imageSnapshots, undefined);
		assert.equal(ids("upload").length, 2);
		assert.throws(() => chatStore.saveMessages(other, [newUserMessage("inline", [
			{ type: "image", data: Buffer.from(image).toString("base64"), mimeType: "image/png" },
		])]), StorageQuotaExceeded);
		await bob.run(async () => assert.equal((await upload(chatStore.createChat("B").id, "12345")).status, 201));
		access(db => shred(db, first));
		assert.equal((await upload(other, "abc")).status, 201);
	});
	const stats = await internal("/internal/stats", "GET").json();
	assert.equal(stats.dbCount, 2);
	assert.ok(stats.volume.totalBytes >= stats.volume.availableBytes);
	assert.equal(stats.perStudent.meanBytes, Math.round(stats.totalBytes / 2));
	assert.ok(stats.perStudent.maxBytes >= stats.perStudent.meanBytes);
	assert.doesNotMatch(JSON.stringify(stats), /alice|bob|private|chat_/);
});

test("volume warning threshold", t => {
	const warn = t.mock.method(console, "warn", () => {});
	checkVolume({ totalBytes: 100, availableBytes: 21 });
	assert.equal(warn.mock.callCount(), 0);
	checkVolume({ totalBytes: 100, availableBytes: 20 });
	assert.equal(warn.mock.callCount(), 1);
});
