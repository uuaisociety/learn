import type { DatabaseSync } from "node:sqlite";
import type { PdfUpload } from "./pdf.ts";
import type { ChatRecord } from "../core/contracts.ts";
import { StorageQuotaExceeded } from "./errors.ts";

export function storageQuota() {
	const bytes = Number(process.env.UUAIS_UPLOAD_QUOTA_BYTES ?? 200 * 1024 * 1024);
	if (!Number.isSafeInteger(bytes) || bytes < 1) throw new Error("Invalid UUAIS_UPLOAD_QUOTA_BYTES");
	return bytes;
}

type Charged = "chat" | "upload" | "material" | "material-image";
export const charged = (kind: string): kind is Charged => ["chat", "upload", "material", "material-image"].includes(kind);

// Charge UTF-8 derived text and stored base64 image data. Image upload records
// are pointers. Count snapshots in the owning chat, including pre-quota chats.
// Inline submissions can also bypass the multipart endpoint entirely.
export function derivedBytes(kind: Charged, value: unknown) {
	if (kind === "material") return (value as { pages: { text: string }[] }).pages.reduce((sum, page) => sum + Buffer.byteLength(page.text), 0);
	if (kind === "material-image") return (value as { data: string }).data.length;
	if (kind === "upload") {
		const { markdown, reading } = value as Partial<PdfUpload>;
		let bytes = Buffer.byteLength(markdown ?? "");
		for (const page of reading ?? []) {
			if (page.kind === "scan") bytes += page.image.data.length;
			else if ("markdown" in page) bytes += Buffer.byteLength(page.markdown);
		}
		return bytes;
	}
	const { imageSnapshots, messages } = value as ChatRecord;
	let bytes = 0;
	for (const image of Object.values(imageSnapshots ?? {})) bytes += image.data.length;
	for (const message of messages ?? []) {
		if (message.role === "user" || message.role === "toolResult") {
			if (Array.isArray(message.content))
				for (const part of message.content) if (part.type === "image") bytes += part.data.length;
		} else if (message.role === "custom" && message.customType === "practice-thinking") {
			const details = message.details as { images?: { data: string }[] } | undefined;
			for (const image of details?.images ?? []) bytes += image.data.length;
		}
	}
	return bytes;
}

// Called inside the same transaction as the record write. Keep only lengths
// and existing record IDs. Deletion or session expiry frees the quota by FK.
export function checkQuota(db: DatabaseSync, id: string, bytes: number,
	load: (kind: "chat" | "upload", key: string) => unknown) {
	if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='attachment_sizes'").get()) {
		// Avoid scanning old histories until the first attachment. Backfill once,
		// under the student's key, without changing any encrypted record.
		if (!bytes) return;
		db.exec(`CREATE TABLE attachment_sizes (
			id TEXT PRIMARY KEY REFERENCES records(id) ON DELETE CASCADE,
			size_bytes INTEGER NOT NULL
		) STRICT`);
		const insert = db.prepare("INSERT INTO attachment_sizes VALUES(?,?)");
		for (const row of db.prepare("SELECT id,kind FROM records WHERE kind IN ('chat','upload')").all()) {
			const kind = row.kind as "chat" | "upload";
			const key = String(row.id).slice(kind.length + 1);
			const size = derivedBytes(kind, load(kind, key));
			if (size) insert.run(String(row.id), size);
		}
	}
	const previous = Number(db.prepare("SELECT size_bytes FROM attachment_sizes WHERE id=?").get(id)?.size_bytes ?? 0);
	if (previous === bytes) return;
	if (bytes > previous) {
		const used = Number(db.prepare("SELECT sum(size_bytes) AS used FROM attachment_sizes").get()?.used);
		if (used + bytes - previous > storageQuota()) throw new StorageQuotaExceeded();
	}
	return () => db.prepare("INSERT OR REPLACE INTO attachment_sizes VALUES(?,?)").run(id, bytes);
}
