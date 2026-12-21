import { randomBytes } from "node:crypto";
import { mkdirSync, readdirSync } from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { validUid } from "./auth.ts";
import { open, seal } from "./crypto.ts";
import { tenant, unlocked } from "./tenant.ts";

export function directory(kind: "users" | "tmp") {
	const root = process.env.UUAIS_DATA_DIR;
	if (!root || !path.isAbsolute(root)) throw new Error("Set an absolute UUAIS_DATA_DIR");
	const dir = path.join(/* turbopackIgnore: true */ root, kind);
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	return dir;
}
export function dbPath(uid: string) {
	if (!validUid(uid)) throw new Error("Invalid uid");
	return path.join(/* turbopackIgnore: true */ directory("users"), uid + ".db");
}
export function users() {
	return readdirSync(directory("users"), { withFileTypes: true })
		.filter(e => e.isFile() && e.name.endsWith(".db"))
		.map(e => e.name.slice(0, -3)).filter(validUid);
}

// Do not load experimental node:sqlite during desktop startup.
export function connect(uid: string) {
	const { DatabaseSync } = process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite");
	const db = new DatabaseSync(dbPath(uid));
	try {
		db.exec(`PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL; PRAGMA secure_delete=ON; PRAGMA foreign_keys=ON;
			CREATE TABLE IF NOT EXISTS deks (
				kind TEXT, id TEXT, wrapped BLOB NOT NULL, PRIMARY KEY(kind,id)
			) STRICT;
			CREATE TABLE IF NOT EXISTS records (
				id TEXT PRIMARY KEY, kind TEXT NOT NULL, key_kind TEXT NOT NULL, key_id TEXT NOT NULL,
				content BLOB NOT NULL, size_bytes INTEGER NOT NULL,
				updated_at INTEGER NOT NULL, last_activity_at INTEGER NOT NULL, pinned INTEGER NOT NULL DEFAULT 0,
				FOREIGN KEY(key_kind,key_id) REFERENCES deks(kind,id) ON DELETE CASCADE
			) STRICT;
			CREATE INDEX IF NOT EXISTS by_key ON records(key_kind,key_id,kind);`);
		return db;
	} catch (error) { db.close(); throw error; }
}

export function transaction<T>(db: DatabaseSync, run: () => T): T {
	db.exec("BEGIN IMMEDIATE");
	try { const result = run(); db.exec("COMMIT"); return result; }
	catch (error) { db.exec("ROLLBACK"); throw error; }
}

export type Kind = "chat" | "job" | "upload" | "graph" | "settings" | "theme" | "courses" | "plugin";
type KeyKind = "session" | "graph" | "settings" | "courses" | "misc";
function keyKind(kind: Kind): KeyKind {
	switch (kind) {
		case "chat": case "job": case "upload": return "session";
		case "theme": return "settings";
		case "plugin": return "misc";
		default: return kind;
	}
}
function keyFor(db: DatabaseSync, kind: KeyKind, id: string, create: boolean) {
	const { uid, dataKey } = unlocked();
	const aad = `${uid}|dek|${kind}|${id}`;
	const row = db.prepare("SELECT wrapped FROM deks WHERE kind=? AND id=?").get(kind, id);
	if (row) return open(dataKey, aad, row.wrapped as Uint8Array);
	if (!create) throw new Error("Missing data encryption key");
	const key = randomBytes(32);
	try {
		db.prepare("INSERT INTO deks VALUES(?,?,?)").run(kind, id, seal(dataKey, aad, key));
		return key;
	} catch (error) { key.fill(0); throw error; }
}

// Reuse a transaction only for nested synchronous calls in the very same
// request scope. Neither a database nor an unwrapped DEK survives a yield.
const openTransactions = new WeakMap<object, DatabaseSync>();

// Verify the account key before allowing a new record family to be created.
// A wrong unlock must not create parallel key domains in an existing DB.
export function access<T>(run: (db: DatabaseSync) => T): T {
	const { uid } = unlocked();
	const scope = tenant.getStore()!;
	const active = openTransactions.get(scope);
	if (active) return run(active);
	const db = connect(uid);
	try {
		return transaction(db, () => {
			keyFor(db, "misc", "0", true).fill(0);
			openTransactions.set(scope, db);
			try { return run(db); } finally { openTransactions.delete(scope); }
		});
	} finally { db.close(); }
}

export function read<T>(kind: Kind, id: string, database?: DatabaseSync): T | null {
	if (!database) return access(db => read<T>(kind, id, db));
	const recordId = kind + ":" + id;
	const row = database.prepare("SELECT key_id, content FROM records WHERE id=? AND kind=?").get(recordId, kind);
	if (!row) return null;
	const key = keyFor(database, keyKind(kind), String(row.key_id), false);
	try {
		const clear = open(key, unlocked().uid + "|records|" + recordId + "|content", row.content as Uint8Array);
		try { return JSON.parse(clear.toString("utf8")) as T; } finally { clear.fill(0); }
	} finally { key.fill(0); }
}

interface WriteOptions { chatId?: string; create?: boolean; activity?: number }
export function write(kind: Kind, id: string, value: unknown, opts: WriteOptions = {}, database?: DatabaseSync): void {
	if (!database) return access(db => write(kind, id, value, opts, db));
	const recordId = kind + ":" + id;
	const family = keyKind(kind);
	const keyId = kind === "chat" ? id : opts.chatId ?? "0";
	const key = keyFor(database, family, keyId, family !== "session" || (kind === "chat" && !!opts.create));
	try {
		const clear = Buffer.from(JSON.stringify(value));
		try {
			const content = seal(key, unlocked().uid + "|records|" + recordId + "|content", clear);
			database.prepare(`INSERT INTO records(id,kind,key_kind,key_id,content,size_bytes,updated_at,last_activity_at)
				VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
				content=excluded.content, size_bytes=excluded.size_bytes, updated_at=excluded.updated_at,
				last_activity_at=max(records.last_activity_at,excluded.last_activity_at)`).run(recordId, kind, family, keyId, content, clear.length, Date.now(), opts.activity ?? Date.now());
			if (kind === "upload") {
				database.prepare("UPDATE records SET last_activity_at=? WHERE kind='chat' AND key_id=?").run(Date.now(), keyId);
			}
		} finally { clear.fill(0); }
	} finally { key.fill(0); }
}

export function ids(kind: Kind, chatId?: string) {
	return access(db => db.prepare("SELECT id FROM records WHERE kind=? AND (? IS NULL OR key_id=?) ORDER BY id")
		.all(kind, chatId ?? null, chatId ?? null).map(row => String(row.id).slice(kind.length + 1)));
}

export function shred(db: DatabaseSync, chatId: string) {
	return db.prepare("DELETE FROM deks WHERE kind='session' AND id=?").run(chatId).changes === 1;
}
