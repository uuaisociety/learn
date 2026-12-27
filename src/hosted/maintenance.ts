import { createReadStream, existsSync, lstatSync, mkdtempSync, readdirSync, rmSync, statfsSync, statSync } from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { backup } from "node:sqlite";
import pkg from "../../package.json" with { type: "json" };
import { DEBUG_DAYS } from "../../lib/hosted-debug.ts";
import { closeDatabases, connect, dbPath, directory, openSnapshot, shred, transaction, users } from "./db.ts";
import { metric, policy } from "./policy.ts";
import { revoke } from "./tenant.ts";

const DAY = 86_400_000;
const copying = new Set<string>();

export function sweepTemporary(now = Date.now(), uid?: string) {
	const root = directory("tmp");
	for (const name of readdirSync(root)) {
		const file = path.join(root, name);
		if (uid ? !name.startsWith(uid + ".") : copying.has(file) || now - lstatSync(file).mtimeMs < 300_000) continue;
		rmSync(file, { force: true, recursive: true });
	}
}

export function erase(uid: string) {
	const filename = dbPath(uid);
	revoke(uid);
	closeDatabases(uid);
	for (const suffix of ["", "-wal", "-shm", "-journal"]) rmSync(filename + suffix, { force: true });
	sweepTemporary(Date.now(), uid);
}

/** Course materials go after six months without activity in the course. */
export const MATERIALS_DAYS = 183;

export function expire(now = Date.now()) {
	const days = policy()?.sessions.expireDays;
	if (!days) return; // Distinguish missing policy from a successful sweep of zero sessions.
	let count = 0;
	for (const uid of users()) {
		const db = connect(uid);
		try {
			const removed = transaction(db, () => {
				const rows = db.prepare("SELECT key_id FROM records WHERE kind='chat' AND pinned=0 AND last_activity_at<=?")
					.all(now - days * DAY);
				return rows.map(row => String(row.key_id)).filter(id => shred(db, id));
			});
			// Deleting a shelf's key deletes its records. No student key is needed.
			const shelves = db.prepare(`DELETE FROM deks WHERE kind='shelf' AND id IN (
				SELECT key_id FROM records WHERE kind='shelf' AND last_activity_at<=?)`).run(now - MATERIALS_DAYS * DAY).changes;
			db.prepare("DELETE FROM records WHERE key_kind='debug' AND kind<>'debug-prompt' AND last_activity_at<=?").run(now - DEBUG_DAYS * DAY);
			count += removed.length;
			if (removed.length || shelves) closeDatabases(uid);
			for (const id of removed) metric("session_expired", uid, id);
		} finally { db.close(); }
	}
	return count;
}

function volumeUsage() {
	const { blocks, bsize, bavail } = statfsSync(directory("users"));
	return { totalBytes: blocks * bsize, availableBytes: bavail * bsize };
}

export function checkVolume(volume = volumeUsage()) {
	if (volume.totalBytes && volume.availableBytes <= volume.totalBytes * 0.2)
		console.warn("Hosted data volume at least 80% full", volume);
}

function stats() {
	const files = users();
	const sessions = { active: 0, expiring: 0, pinned: 0 };
	let totalBytes = 0, maxBytes = 0;
	const cutoff = Date.now() - ((policy()?.sessions.expireDays ?? Infinity) - 7) * DAY;
	for (const uid of files) {
		const filename = dbPath(uid);
		let bytes = 0;
		for (const suffix of ["", "-wal", "-shm", "-journal"]) bytes += statSync(filename + suffix, { throwIfNoEntry: false })?.size ?? 0;
		totalBytes += bytes;
		maxBytes = Math.max(maxBytes, bytes);
		const db = connect(uid);
		try {
			for (const row of db.prepare("SELECT last_activity_at,pinned FROM records WHERE kind='chat'").all())
				sessions[row.pinned ? "pinned" : Number(row.last_activity_at) <= cutoff ? "expiring" : "active"]++;
		} finally { db.close(); }
	}
	return { dbCount: files.length, totalBytes, sessions, volume: volumeUsage(),
		perStudent: { maxBytes, meanBytes: files.length ? Math.round(totalBytes / files.length) : 0 } };
}

// POSIX ustar, with a POSIX extended path for Firebase ids over 91 bytes.
function header(name: string, size: number, type = "0") {
	const buf = Buffer.alloc(512);
	const octal = (at: number, width: number, value: number) => {
		const text = value.toString(8);
		if (text.length >= width) throw new Error("Tar field overflow");
		buf.write(text.padStart(width - 1, "0"), at);
	};
	buf.write(name, 0, 100);
	octal(100, 8, 0o600); octal(108, 8, 0); octal(116, 8, 0);
	octal(124, 12, size); octal(136, 12, Math.floor(Date.now() / 1000));
	buf.fill(32, 148, 156);
	buf.write(type, 156);
	buf.write("ustar\0" + "00", 257);
	octal(148, 7, buf.reduce((sum, byte) => sum + byte, 0));
	buf[154] = 0;
	return buf;
}

const padding = (size: number) => Buffer.alloc((512 - size % 512) % 512);

export async function* backups() {
	for (const uid of users()) {
		if (!existsSync(dbPath(uid))) continue;
		const temp = mkdtempSync(path.join(directory("tmp"), uid + ".backup-"));
		copying.add(temp);
		try {
			const file = path.join(temp, "snapshot.db");
			const { db, close } = openSnapshot(uid);
			try {
				await backup(db, file);
				if (!db.isOpen) throw new Error("Snapshot revoked");
			} finally { close(); }
			const size = statSync(file).size;
			const name = "users/" + uid + ".db";
			if (name.length > 100) {
				const record = " path=" + name + "\n";
				const pax = Buffer.from(String(record.length + 3) + record);
				yield header("PaxHeader", pax.length, "x");
				yield pax;
				yield padding(pax.length);
			}
			yield header(name.length <= 100 ? name : "snapshot.db", size);
			yield* createReadStream(file);
			yield padding(size);
		} finally {
			copying.delete(temp);
			rmSync(temp, { recursive: true, force: true });
		}
	}
	yield Buffer.alloc(1024);
}

export function stream(chunks: AsyncIterable<Uint8Array> | Iterable<Uint8Array>, type: string, name: string) {
	return new Response(Readable.toWeb(Readable.from(chunks, { objectMode: false })) as ReadableStream<Uint8Array>, {
		headers: { "content-type": type, "content-disposition": 'attachment; filename="' + name + '"', "cache-control": "no-store" },
	});
}

export function internal(pathname: string, method: string) {
	if (method === "GET") {
		if (pathname === "/internal/health") return Response.json({ ok: true, version: pkg.version });
		if (pathname === "/internal/stats") return Response.json(stats());
		if (pathname === "/internal/backup") return stream(backups(), "application/x-tar", "users.tar");
	}
	const match = /^\/internal\/users\/([a-zA-Z0-9_-]{1,128})\/erase$/.exec(pathname);
	if (method === "POST" && match) {
		erase(match[1]!);
		return new Response(null, { status: 204 });
	}
	return new Response(null, { status: 404 });
}
