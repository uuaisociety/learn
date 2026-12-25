/** Records are compressed before they are sealed. Records from before that stay readable. */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const root = mkdtempSync(join(tmpdir(), "packed-"));
Object.assign(process.env, { UUAIS_HOSTED: "1", UUAIS_DATA_DIR: root });
delete process.env.UUAIS_UPLOAD_QUOTA_BYTES;
const { lease } = await import("../src/hosted/tenant.ts");
const { access, closeDatabases, read, write } = await import("../src/hosted/db.ts");
const { open, seal } = await import("../src/hosted/crypto.ts");
const dataKey = randomBytes(32);
const user = lease("alice", dataKey, 300_000);
after(() => { user.release(); closeDatabases(); rmSync(root, { recursive: true, force: true }); });
const stored = (id: string) => access(db => db.prepare("SELECT length(content) AS sealed, size_bytes AS clear FROM records WHERE id=?").get(id)) as { sealed: number; clear: number };

test("text and pictures take less space and read back the same", () => user.run(() => {
	const page = "Gränsvärdet av en summa är summan av gränsvärdena, om båda finns. ";
	const text = { pages: Array.from({ length: 40 }, (_, i) => ({ number: i + 1, text: `${i} ${page.repeat(30)}` })) };
	const picture = { data: randomBytes(300_000).toString("base64"), mimeType: "image/jpeg" };
	write("shelf", "s", { files: [] }, { create: true });
	write("material", "s/f1", text, { chatId: "s" });
	write("material-image", "s/f1/1", picture, { chatId: "s" });
	write("settings", "small", { a: 1 });
	assert.deepEqual(read("material", "s/f1"), text);
	assert.deepEqual(read("material-image", "s/f1/1"), picture);
	assert.deepEqual(read("settings", "small"), { a: 1 });
	const words = stored("material:s/f1"), image = stored("material-image:s/f1/1");
	assert.ok(words.sealed < words.clear / 4, JSON.stringify(words));
	assert.ok(image.sealed < image.clear * 0.78, `base64 costs a third: ${JSON.stringify(image)}`);
}));

test("a record sealed without compression still opens", () => user.run(() => {
	const value = { note: "from before ".repeat(100) };
	write("graph", "old", {});
	access(db => {
		const { key_id } = db.prepare("SELECT key_id FROM records WHERE id='graph:old'").get()!;
		const { wrapped } = db.prepare("SELECT wrapped FROM deks WHERE kind='graph' AND id=?").get(String(key_id))!;
		const key = open(dataKey, `alice|dek|graph|${key_id}`, wrapped as Uint8Array);
		db.prepare("UPDATE records SET content=? WHERE id='graph:old'").run(seal(key, "alice|records|graph:old|content", Buffer.from(JSON.stringify(value))));
	});
	assert.deepEqual(read("graph", "old"), value);
}));
