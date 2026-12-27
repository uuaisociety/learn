import type { ChatSummary, ExtractionRunUsage } from "../core/contracts.ts";
import { charged, checkQuota, derivedBytes } from "./quota.ts";
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { constants, zstdCompressSync, zstdDecompressSync } from "node:zlib";
import { failureInfo, storageFailure } from "./errors.ts";
import { validUid } from "./auth.ts";
import { open, seal } from "./crypto.ts";
import { tenant, unlocked } from "./tenant.ts";

function location(kind: "users" | "tmp" | ".") {
	const root = process.env.UUAIS_DATA_DIR;
	if (!root || !path.isAbsolute(root)) throw new Error("Set an absolute UUAIS_DATA_DIR");
	return path.join(/* turbopackIgnore: true */ root, kind);
}
export function directory(kind: "users" | "tmp" | ".") {
	const dir = location(kind);
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	return dir;
}
function filename(uid: string) {
	if (!validUid(uid)) throw new Error("Invalid uid");
	return path.join(/* turbopackIgnore: true */ location("users"), uid + ".db");
}
export function dbPath(uid: string) {
	directory("users");
	return filename(uid);
}
export function users() {
	return readdirSync(directory("users"), { withFileTypes: true })
		.filter(e => e.isFile() && e.name.endsWith(".db"))
		.map(e => e.name.slice(0, -3)).filter(validUid);
}

// Keep only connections to encrypted files. The Node guard and Next route
// bundles must see the same LRU and the same synchronous transaction scopes.
interface ChatIndex {
	summary: ChatSummary;
	extractions?: ExtractionRunUsage[];
}
interface Handles {
	idle?: { at: number; timer: NodeJS.Timeout };
	summaries: WeakMap<DatabaseSync, Map<string, { revision: string; digest: string; sealed: Buffer }>>;
	cache: Map<string, { db: DatabaseSync; used: number }>;
	active: WeakMap<object, DatabaseSync>;
	snapshots: Map<DatabaseSync, string>;
}
const shared = globalThis as typeof globalThis & { __uuaisHandles?: Handles };
const handles: Handles = shared.__uuaisHandles ??= {
	summaries: new WeakMap(), cache: new Map(), active: new WeakMap(), snapshots: new Map(),
};
const limit = 512;
const idleMs = 5 * 60_000;

// Cache hits move to the back, so the first entry has the next deadline.
function armIdle() {
	const first = handles.cache.values().next().value;
	const at = first && first.used + idleMs;
	if (at === handles.idle?.at) return;
	clearTimeout(handles.idle?.timer);
	delete handles.idle;
	if (at === undefined) return;
	// Never keep the current request's tenant scope alive through this timer.
	const timer = tenant.exit(() => setTimeout(() => {
		delete handles.idle;
		evictIdle();
	}, at - Date.now()).unref());
	handles.idle = { at, timer };
}

function evict(file: string) {
	const entry = handles.cache.get(file);
	if (!entry) return;
	handles.cache.delete(file);
	handles.summaries.delete(entry.db);
	entry.db.close(); // SQLite checkpoints the WAL on last close.
}

export function closeDatabases(uid?: string) {
	const target = uid === undefined ? undefined : filename(uid);
	for (const [db, file] of handles.snapshots) {
		if (target && target !== file) continue;
		db.close();
		handles.snapshots.delete(db);
	}
	if (target) evict(target);
	else for (const file of handles.cache.keys()) evict(file);
	armIdle();
}

export function evictIdle(now = Date.now()) {
	for (const [file, entry] of handles.cache) {
		if (entry.used > now - idleMs && handles.cache.size <= limit) break;
		if (!entry.db.isTransaction) evict(file);
	}
	armIdle();
}

// Do not load experimental node:sqlite during desktop startup.
function openFile(uid: string) {
	const { DatabaseSync } = process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite");
	const file = dbPath(uid);
	let db: DatabaseSync | undefined;
	try {
		db = new DatabaseSync(file);
		db.exec("PRAGMA busy_timeout=3000; PRAGMA secure_delete=ON; PRAGMA foreign_keys=ON");
		// Deployed databases already have these three objects. Check the
		// persistent schema on open without writing a version to old files.
		const schema = db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE name IN ('deks','records','by_key')").get();
		if (db.prepare("PRAGMA journal_mode").get()?.journal_mode !== "wal") db.exec("PRAGMA journal_mode=WAL");
		if (schema?.n !== 3) {
			db.exec(`BEGIN;
			CREATE TABLE IF NOT EXISTS deks (
				kind TEXT, id TEXT, wrapped BLOB NOT NULL, PRIMARY KEY(kind,id)
			) STRICT;
			CREATE TABLE IF NOT EXISTS records (
				id TEXT PRIMARY KEY, kind TEXT NOT NULL, key_kind TEXT NOT NULL, key_id TEXT NOT NULL,
				content BLOB NOT NULL, size_bytes INTEGER NOT NULL,
				updated_at INTEGER NOT NULL, last_activity_at INTEGER NOT NULL, pinned INTEGER NOT NULL DEFAULT 0,
				FOREIGN KEY(key_kind,key_id) REFERENCES deks(kind,id) ON DELETE CASCADE
			) STRICT;
			CREATE INDEX IF NOT EXISTS by_key ON records(key_kind,key_id,kind);
			COMMIT;`);
		}
		return { db, temporary: false };
	} catch (error) {
		db?.close();
		// A clean WAL database without sidecars needs a writable directory
		// even for SQLite mode=ro. Never ignore a live WAL or hot journal.
		if (!storageFailure(error) || !statSync(file, { throwIfNoEntry: false })?.size ||
			["-wal", "-journal"].some(s => statSync(file + s, { throwIfNoEntry: false })?.size)) throw error;
		return { db: new DatabaseSync(pathToFileURL(file).href + "?immutable=1", { readOnly: true }), temporary: true };
	}
}

// Independent, caller-owned connection for keyless maintenance and backup.
export function connect(uid: string) {
	return openFile(uid).db;
}

// Streams can outlive a cache entry. Own their connections independently,
// but make them reachable for erasure and bounded shutdown.
export function openSnapshot(uid: string) {
	const db = connect(uid);
	handles.snapshots.set(db, filename(uid));
	return {
		db,
		close() {
			handles.snapshots.delete(db);
			if (db.isOpen) db.close();
		},
	};
}

function acquire(file: string, uid: string) {
	if (handles.idle && Date.now() >= handles.idle.at) evictIdle();
	const hit = handles.cache.get(file);
	if (hit) {
		handles.cache.delete(file);
		hit.used = Date.now();
		handles.cache.set(file, hit);
		armIdle();
		return { db: hit.db, temporary: false };
	}
	const entry = openFile(uid);
	if (!entry.temporary) {
		handles.cache.set(file, { db: entry.db, used: Date.now() });
		armIdle();
	}
	return entry;
}

export function transaction<T>(db: DatabaseSync, run: () => T): T {
	// Deferred BEGIN takes a write lock only on the first mutation.
	db.exec("BEGIN");
	try { const result = run(); db.exec("COMMIT"); return result; }
	catch (error) {
		// total_changes() counts rolled-back writes too. Discard any index
		// entries computed against uncommitted content.
		handles.summaries.delete(db);
		if (db.isTransaction) db.exec("ROLLBACK");
		throw error;
	}
}

export type Kind = "chat" | "feedback" | "job" | "upload" | "graph" | "settings" | "theme" | "courses" | "plugin"
	| "shelf" | "material" | "material-image" | "material-chat"
	| "debug-call" | "debug-turn" | "debug-part" | "debug-version" | "debug-prompt";
type KeyKind = "session" | "graph" | "settings" | "courses" | "misc" | "shelf" | "debug";
function keyKind(kind: Kind): KeyKind {
	switch (kind) {
		case "chat": case "feedback": case "job": case "upload": return "session";
		case "theme": return "settings";
		case "plugin": return "misc";
		// One key per course's materials. The key id is random: a course
		// reference must never appear outside sealed content.
		case "material": case "material-image": case "material-chat": return "shelf";
		// One key per session, so deleting the session deletes these too.
		case "debug-call": case "debug-turn": case "debug-part": case "debug-version": case "debug-prompt": return "debug";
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

// Verify every lease, including cache hits. Only a brand-new account needs
// to insert the misc key. All clear keys are wiped before returning to callers.
export function access<T>(run: (db: DatabaseSync) => T): T {
	const { uid } = unlocked();
	const scope = tenant.getStore()!;
	const active = handles.active.get(scope);
	if (active) return run(active);
	const file = filename(uid);
	try {
		const { db, temporary } = acquire(file, uid);
		try {
			return transaction(db, () => {
				keyFor(db, "misc", "0", true).fill(0);
				handles.active.set(scope, db);
				try { return run(db); } finally { handles.active.delete(scope); }
			});
		} finally {
			if (temporary) db.close();
			else if (handles.cache.size > limit) evictIdle();
		}
	} catch (error) {
		if (storageFailure(error)) {
			evict(file); // retry with a writable handle after recovery
			armIdle();
			scope.storageError = failureInfo(error);
		}
		throw error;
	}
}

// Keep one read snapshot across ZIP backpressure, without holding the
// request cache in a transaction or collecting decrypted records in memory.
export function* snapshot<T>(rows: Generator<T>) {
	const { uid } = unlocked();
	const scope = tenant.getStore()!;
	const { db, close } = openSnapshot(uid);
	try {
		db.exec("BEGIN");
		keyFor(db, "misc", "0", false).fill(0);
		for (;;) {
			if (tenant.getStore() !== scope || unlocked().uid !== uid) throw new Error("Invalid export scope");
			handles.active.set(scope, db);
			let next;
			try { next = rows.next(); } finally { handles.active.delete(scope); }
			if (next.done) return;
			yield next.value;
		}
	} finally { close(); }
}

export function read<T>(kind: Kind, id: string, database?: DatabaseSync): T | null {
	if (!database) return access(db => read<T>(kind, id, db));
	const recordId = kind + ":" + id;
	const row = database.prepare("SELECT key_id, content FROM records WHERE id=? AND kind=?").get(recordId, kind);
	if (!row) return null;
	const key = keyFor(database, keyKind(kind), String(row.key_id), false);
	try {
		return decode<T>(key, unlocked().uid + "|records|" + recordId + "|content", row.content as Uint8Array);
	} finally { key.fill(0); }
}

// Sealed bytes look random and no longer compress, so make a record smaller
// before sealing it. JSON never starts with the first byte of a zstd frame, so
// records written before this need no marker and stay readable.
const ZSTD = 0x28;
const SMALL = 256;
function pack(clear: Buffer) {
	if (clear.length < SMALL) return clear;
	const packed = zstdCompressSync(clear, { params: { [constants.ZSTD_c_compressionLevel]: 3 } });
	if (packed.length < clear.length) return packed;
	packed.fill(0);
	return clear;
}

function decode<T>(key: Buffer, aad: string, content: Uint8Array): T {
	const packed = open(key, aad, content);
	let clear = packed;
	try {
		if (packed[0] === ZSTD) clear = zstdDecompressSync(packed);
		return JSON.parse(clear.toString("utf8")) as T;
	} finally { clear.fill(0); packed.fill(0); }
}

// Cache only sealed, record-derived fields on the live SQLite handle. A hit
// still requires the current session DEK and the exact authenticated record:
// timestamps can collide, and another connection can replace or damage a row.
// No persistent schema or writes on a cold read. Cap each handle at 256 KiB
// of sealed data, leaving unusually large extraction logs uncached.
export function readChatIndex(id: string, project: (value: unknown) => ChatIndex | null): ChatIndex | null {
	return access(db => {
		// Within this read snapshot SQLite tracks commits from other handles
		// (data_version) and mutations on this one (total_changes). After any
		// change, compare ciphertext digests before reusing unaffected entries.
		const version = db.prepare("SELECT data_version, total_changes() AS writes FROM pragma_data_version").get()!;
		const revision = version.data_version + ":" + version.writes;
		let cache = handles.summaries.get(db);
		if (!cache) handles.summaries.set(db, cache = new Map());
		const hit = cache.get(id);
		const uid = unlocked().uid;
		const aad = (digest: string) => `${uid}|summary|${id}|${digest}`;
		if (hit?.revision === revision) {
			const key = keyFor(db, "session", id, false);
			try { return decode<ChatIndex>(key, aad(hit.digest), hit.sealed); }
			finally { key.fill(0); }
		}
		const row = db.prepare("SELECT key_id, content FROM records WHERE id=? AND kind='chat'").get("chat:" + id);
		if (!row) return null;
		const content = row.content as Uint8Array;
		const digest = createHash("sha256").update(content).digest("base64url");
		const key = keyFor(db, "session", String(row.key_id), false);
		try {
			if (hit?.digest === digest && row.key_id === id) {
				const index = decode<ChatIndex>(key, aad(digest), hit.sealed);
				hit.revision = revision;
				return index;
			}
			const index = project(decode(key, uid + "|records|chat:" + id + "|content", content));
			if (index && row.key_id === id && (hit || cache.size < 128)) {
				const clear = Buffer.from(JSON.stringify(index));
				try {
					if (clear.length <= 2048) {
						const sealed = seal(key, aad(digest), clear);
						if (sealed.length <= 2048) cache.set(id, { revision, digest, sealed });
					}
				} finally { clear.fill(0); }
			}
			return index;
		} finally { key.fill(0); }
	});
}

/** chatId is the owning session, or the owning shelf for course materials. */
interface WriteOptions { chatId?: string; create?: boolean; activity?: number }
export function write(kind: Kind, id: string, value: unknown, opts: WriteOptions = {}, database?: DatabaseSync): void {
	if (!database) return access(db => write(kind, id, value, opts, db));
	const recordId = kind + ":" + id;
	const family = keyKind(kind);
	const keyId = kind === "chat" || kind === "shelf" ? id : opts.chatId ?? "0";
	const saveSize = charged(kind)
		? checkQuota(database, recordId, derivedBytes(kind, value), (type, key) => read(type, key, database))
		: undefined;
	// A late write must not bring back a deleted session or shelf.
	const key = keyFor(database, family, keyId, (family !== "session" && family !== "shelf") || ((kind === "chat" || kind === "shelf") && !!opts.create));
	try {
		const clear = Buffer.from(JSON.stringify(value));
		const packed = pack(clear);
		try {
			const content = seal(key, unlocked().uid + "|records|" + recordId + "|content", packed);
			database.prepare(`INSERT INTO records(id,kind,key_kind,key_id,content,size_bytes,updated_at,last_activity_at)
				VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
				content=excluded.content, size_bytes=excluded.size_bytes, updated_at=excluded.updated_at,
				last_activity_at=max(records.last_activity_at,excluded.last_activity_at)`).run(recordId, kind, family, keyId, content, clear.length, Date.now(), opts.activity ?? Date.now());
			saveSize?.();
			if (kind === "upload") {
				database.prepare("UPDATE records SET last_activity_at=? WHERE kind='chat' AND key_id=?").run(Date.now(), keyId);
			}
		} finally { clear.fill(0); packed.fill(0); }
	} finally { key.fill(0); }
}

export function ids(kind: Kind, chatId?: string) {
	return access(db => db.prepare("SELECT id FROM records WHERE kind=? AND (? IS NULL OR key_id=?) ORDER BY id")
		.all(kind, chatId ?? null, chatId ?? null).map(row => String(row.id).slice(kind.length + 1)));
}

export function shred(db: DatabaseSync, chatId: string) {
	db.prepare("DELETE FROM deks WHERE kind='debug' AND id=?").run(chatId);
	return db.prepare("DELETE FROM deks WHERE kind='session' AND id=?").run(chatId).changes === 1;
}
