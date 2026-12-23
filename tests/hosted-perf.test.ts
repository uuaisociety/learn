import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import { once } from "node:events";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, afterEach, test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { access, closeDatabases, dbPath, evictIdle, read, snapshot, write } from "../src/hosted/db.ts";
import { storageFailure } from "../src/hosted/errors.ts";
import { backups, erase } from "../src/hosted/maintenance.ts";
import { drain } from "../src/hosted/shutdown.ts";
import { lease, Locked, unlocked, withKey } from "../src/hosted/tenant.ts";

mkdirSync("tmp", { recursive: true });
const root = mkdtempSync(join(process.cwd(), "tmp", "perf-"));
const secret = randomBytes(32);
const key = randomBytes(32);
Object.assign(process.env, {
	UUAIS_HOSTED: "1", UUAIS_DATA_DIR: root,
	UUAIS_GATEWAY_HMAC_SECRET: secret.toString("base64url"), UUAIS_APP_HMAC_SECRET: randomBytes(32).toString("base64url"),
});
const { guarded } = await import("../src/hosted/entry.ts");
const { removeSession } = await import("../src/hosted/stores.ts");
afterEach(() => {
	closeDatabases();
	rmSync(join(root, "users"), { recursive: true, force: true });
});
after(() => {
	closeDatabases();
	rmSync(root, { force: true, recursive: true });
});

function as<T>(uid: string, fn: () => T, data = key) {
	const scope = lease(uid, Buffer.from(data), 30_000);
	try { return scope.run(fn); } finally { scope.release(); }
}
const handle = () => access(db => db);
async function listen(server: Server) {
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	return "http://127.0.0.1:" + (server.address() as AddressInfo).port;
}

test("leases reuse only their own handle, authenticate every hit and evict idle files", () => {
	const alice = as("alice", handle);
	const bob = as("bob", handle);
	assert.notEqual(bob, alice);
	assert.equal(as("alice", handle), alice);
	assert.throws(() => as("alice", handle, randomBytes(32)), /authentication/);
	assert.throws(handle, Locked);
	evictIdle(Date.now() + 6 * 60_000);
	assert.ok(!alice.isOpen && !bob.isOpen);
	assert.notEqual(as("alice", handle), alice);
});

test("the earliest idle deadline closes handles, following touches and explicit closes", t => {
	const minute = 60_000;
	t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() });
	const alice = as("alice", handle);
	t.mock.timers.tick(minute);
	const bob = as("bob", handle);
	t.mock.timers.tick(minute);
	assert.equal(as("alice", handle), alice);
	t.mock.timers.tick(4 * minute - 1);
	assert.ok(bob.isOpen && alice.isOpen);
	t.mock.timers.tick(1);
	assert.ok(!bob.isOpen && alice.isOpen);
	const next = as("bob", handle);
	closeDatabases("alice");
	assert.ok(!alice.isOpen);
	t.mock.timers.tick(5 * minute - 1);
	assert.ok(next.isOpen);
	t.mock.timers.tick(1);
	assert.ok(!next.isOpen);
});

test("after suspend an expired lease is wiped at use and idle handles close before reuse", t => {
	t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
	const db = as("alice", handle);
	const bytes = Buffer.from(key);
	const scope = lease("alice", bytes, 10 * 60_000);
	t.mock.timers.tick(10 * 60_000 - 1);
	assert.equal(scope.run(unlocked).dataKey, bytes);
	t.mock.timers.tick(1);
	assert.throws(() => scope.run(unlocked), Locked);
	assert.ok(bytes.every(byte => byte === 0));
	assert.notEqual(as("alice", handle), db);
	assert.ok(!db.isOpen);
});

test("shredding closes cached connections and erasure revokes leases and removes sidecars", () => {
	const db = as("alice", handle);
	as("alice", () => {
		write("chat", "one", {}, { create: true });
		write("upload", "attachment", {}, { chatId: "one" });
		assert.ok(removeSession("one"));
		assert.equal(db.isOpen, false);
		assert.equal(read("upload", "attachment"), null);
		const next = handle();
		const file = dbPath("alice");
		erase("alice");
		assert.equal(next.isOpen, false);
		assert.throws(handle, Locked);
		for (const suffix of ["", "-shm", "-wal", "-journal"]) assert.ok(!existsSync(file + suffix));
	});
});

test("storage errors include filesystem failures and primary and extended SQLite I/O codes", () => {
	for (const code of ["EROFS", "ENOSPC", "SQLITE_FULL", "SQLITE_READONLY", "SQLITE_IOERR"])
		assert.ok(storageFailure({ code }), code);
	for (const errcode of [8, 13, 10, 266, 778, 4874])
		assert.ok(storageFailure({ code: "ERR_SQLITE_ERROR", errcode }), String(errcode));
	assert.equal(storageFailure({ code: "ERR_SQLITE_ERROR", errcode: 19 }), false);
});

test("read-only directory with checkpointed WAL and no sidecars supports cold reads and recovery", () => {
	const file = dbPath("bob");
	as("bob", () => write("settings", "0", "before"));
	closeDatabases();
	chmodSync(file, 0o400);
	chmodSync(dirname(file), 0o500);
	try {
		as("bob", () => {
			assert.equal(read("settings", "0"), "before");
			assert.throws(() => write("settings", "0", "lost"), storageFailure);
			assert.equal(read("settings", "0"), "before");
		});
	} finally {
		chmodSync(dirname(file), 0o700);
		chmodSync(file, 0o600);
	}
	as("bob", () => write("settings", "0", "after"));
});

test("export sees one version across yields and backup includes committed WAL data", async () => {
	as("bob", () => {
		write("settings", "0", "after");
		const rows = snapshot((function* () {
			yield read("settings", "0");
			yield read("settings", "0");
		})());
		assert.equal(rows.next().value, "after");
		as("bob", () => write("settings", "0", "changed"));
		assert.equal(rows.next().value, "after");
		assert.ok(rows.next().done);
		write("settings", "extra", "sensitive");
	});
	const chunks = [];
	for await (const chunk of backups()) chunks.push(chunk);
	const tar = Buffer.concat(chunks);
	assert.ok(!tar.includes("sensitive"));
	const size = parseInt(tar.toString("ascii", 124, 135), 8);
	const file = join(root, "restored.db");
	writeFileSync(file, tar.subarray(512, 512 + size));
	const db = new DatabaseSync(file);
	try {
		assert.equal(db.prepare("PRAGMA integrity_check").get()?.integrity_check, "ok");
		assert.ok(db.prepare("SELECT 1 FROM records WHERE id='settings:extra'").get());
	} finally { db.close(); }
});

test("guard logs only safe route/class/code, including a Next-caught SQLite write failure", async t => {
	const log = t.mock.method(console, "error", () => {});
	const server = createServer(guarded(async (req, res) => {
		if (req.url === "/api/chats") {
			access(db => db.exec("PRAGMA query_only=ON"));
			try { write("settings", "0", "private"); }
			catch { res.statusCode = 500; res.end(); return; }
		}
		throw Object.assign(new TypeError("private"), { code: req.url?.startsWith("/chat/") ? "private" : "ENOSPC" });
	}));
	const origin = await listen(server);
	const iat = Math.floor(Date.now() / 1000);
	const body = "v1." + Buffer.from(JSON.stringify({ uid: "private", sid: "private", admin: false, iat, exp: iat + 60 })).toString("base64url");
	const headers = {
		"x-uuais-identity": body + "." + createHmac("sha256", secret).update(body).digest("base64url"),
		"x-uuais-data-key": key.toString("base64url"), "x-other": "private",
	};
	try {
		for (const path of ["/api/themes/private?q=private", "/api/chats"]) {
			const res = await fetch(origin + path, { headers });
			assert.equal(res.status, 500);
			const json = await res.json();
			assert.equal(json.error.code, "uuais_storage");
			assert.match(json.error.message, /save/);
		}
		const page = await fetch(origin + "/chat/private", { headers });
		assert.equal(page.status, 500);
		assert.match(page.headers.get("content-type")!, /text\/html/);
		assert.match(await page.text(), /try again/);
		const calls = log.mock.calls.map(c => c.arguments);
		assert.equal(calls.length, 3);
		assert.deepEqual(calls[0]![1], { route: "/api/themes", class: "TypeError", code: "ENOSPC" });
		assert.deepEqual(calls[1]![1], { route: "/api/chats", class: "Error", code: "SQLITE_8" });
		for (const value of ["private", ...Object.values(headers)]) assert.ok(!JSON.stringify(calls).includes(value));
	} finally { server.close(); }
});

test("shutdown stops admission, drains HTTP and a detached turn, then closes the DB", async () => {
	let finish!: () => void;
	const pending = new Promise<void>(resolve => { finish = resolve; });
	let turn!: Promise<void>;
	const db = as("bob", handle);
	const server = createServer((_req, res) => {
		res.write("start");
		turn = as("bob", () => withKey(async () => {
			await pending;
			write("settings", "0", "settled");
		}, true));
		res.end("end");
	});
	const origin = await listen(server);
	assert.equal(await (await fetch(origin)).text(), "startend");
	let closed = false;
	const draining = drain(server, 3000, async () => { closed = true; });
	assert.ok(!server.listening);
	await setImmediate();
	assert.ok(!closed && db.isOpen);
	finish();
	await turn;
	assert.ok(await draining);
	assert.ok(closed && !db.isOpen);
	assert.equal(as("bob", () => read("settings", "0")), "settled");
});

test("deadline bounds a stuck connection and closes handles", async () => {
	const db = as("bob", handle);
	const server = createServer((_req, res) => res.write("pending"));
	const response = await fetch(await listen(server));
	assert.equal(await drain(server, 20, async () => {}), false);
	assert.ok(!db.isOpen);
	await assert.rejects(response.text());
});

test("sealed session summaries follow content, lease, retention and deletion", async () => {
	const { chatStore, hostedChatCosts, hostedChatTitle } = await import("../src/store/chats.ts");
	const id = "shared";
	const date = new Date().toISOString();
	const record = { id, title: "Alice", createdAt: date, updatedAt: date, messages: [],
		extractions: [{ startedAt: 123 }] };
	as("alice", () => {
		write("chat", id, record, { create: true });
		const first = chatStore.listChats()[0]!;
		assert.equal(first.title, "Alice");
		assert.ok(!("messages" in first) && !("extractions" in first));
		first.title = "Caller mutation";
		assert.equal(hostedChatTitle(id), "Alice");
		assert.deepEqual(hostedChatCosts(), [{ title: "Alice", extractions: record.extractions }]);
		assert.deepEqual(chatStore.listChats(), chatStore.listChats(r => r.messages));
		let projected = 0;
		chatStore.listChats(r => { projected++; return r.messages; });
		assert.equal(projected, 1);
		access(db => db.prepare("UPDATE records SET pinned=1 WHERE id='chat:shared'").run());
		assert.equal(Reflect.get(chatStore.listChats()[0]!, "pinned"), true);
		// Same timestamps and byte length, rewritten without using the chat adapter.
		write("chat", id, { ...record, title: "Other" });
		assert.equal(hostedChatTitle(id), "Other");
		assert.equal(chatStore.listChats()[0]?.title, "Other");
	});
	assert.throws(() => as("alice", () => chatStore.listChats(), randomBytes(32)), /authentication/);
	assert.throws(() => hostedChatTitle(id), Locked);
	as("bob", () => {
		write("chat", id, { ...record, title: "Bob" }, { create: true });
		assert.equal(hostedChatTitle(id), "Bob");
	});
	as("alice", () => {
		assert.equal(hostedChatTitle(id), "Other");
		assert.ok(removeSession(id));
		assert.equal(hostedChatTitle(id), undefined);
		assert.deepEqual(chatStore.listChats(), []);
	});
	assert.equal(as("bob", () => hostedChatTitle(id)), "Bob");
});

test("a cached summary cannot mask ciphertext damage or bypass its session key", async () => {
	const { hostedChatTitle } = await import("../src/store/chats.ts");
	as("alice", () => {
		write("chat", "one", { id: "one", updatedAt: "now", messages: [], title: "Before" }, { create: true });
		assert.equal(hostedChatTitle("one"), "Before");
		const db = handle();
		const content = db.prepare("SELECT content FROM records WHERE id='chat:one'").get()!.content as Uint8Array;
		content[18] = content[18]! ^ 1;
		db.prepare("UPDATE records SET content=? WHERE id='chat:one'").run(content);
		assert.throws(() => hostedChatTitle("one"), /authentication/);
		content[18] = content[18]! ^ 1;
		db.prepare("UPDATE records SET content=? WHERE id='chat:one'").run(content);
		assert.equal(hostedChatTitle("one"), "Before");
		db.prepare("UPDATE deks SET wrapped=zeroblob(61) WHERE kind='session'").run();
		assert.throws(() => hostedChatTitle("one"), /Invalid sealed/);
	});
});

test("summary cache sees external commits and forgets uncommitted snapshots", async () => {
	const { hostedChatTitle } = await import("../src/store/chats.ts");
	as("alice", () => {
		const record = { id: "one", title: "Initial", updatedAt: "now", messages: [] };
		write("chat", "one", record, { create: true });
		assert.equal(hostedChatTitle("one"), "Initial");
		assert.throws(() => access(() => {
			write("chat", "one", { ...record, title: "Rolled back" });
			assert.equal(hostedChatTitle("one"), "Rolled back");
			throw new Error("cancel");
		}), /cancel/);
		assert.equal(hostedChatTitle("one"), "Initial");
		const other = new DatabaseSync(dbPath("alice"));
		try {
			write("chat", "one", { ...record, title: "Committed" }, {}, other);
			assert.equal(hostedChatTitle("one"), "Committed");
		} finally { other.close(); }
	});
});
