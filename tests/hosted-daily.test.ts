import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { nextMaintenance, startMaintenance } from "../src/hosted/daily.ts";
import { directory } from "../src/hosted/db.ts";
import { guarded } from "../src/hosted/entry.ts";
import { ensurePolicy } from "../src/hosted/policy.ts";

const hour = 3_600_000;
const boot = Date.parse("2026-03-28T02:31:00Z");
const next = Date.parse("2026-03-29T01:30:00Z");
const model = { id: "test" };
const doc = {
	version: 1, updatedAt: new Date(boot).toISOString(), killSwitch: false, allowlist: ["test"],
	models: { tutor: model, side: model, background: model, vision: model, safety: { ...model, mode: "off" } },
	sessions: { expireDays: 30, warnFromDay: 23 }, uploads: { maxBytes: 4096, maxPdfPages: 1 },
};
let root: string, record: string;
beforeEach(() => {
	Object.assign(globalThis, { __uuaisPolicy: undefined, __uuaisPolicyFetchedAt: undefined, __uuaisPolicyAttemptAt: undefined });
	root = mkdtempSync(join(tmpdir(), "daily-"));
	record = join(root, "maintenance.last");
	Object.assign(process.env, {
		UUAIS_DATA_DIR: root, UUAIS_GATEWAY_INTERNAL_URL: "http://gateway.test",
		UUAIS_APP_HMAC_SECRET: randomBytes(32).toString("base64url"),
	});
});
afterEach(() => rmSync(root, { force: true, recursive: true }));

test("03:30 Stockholm follows both DST transitions and rolls over at the exact boundary", () => {
	assert.equal(nextMaintenance(next - 1), next);
	assert.equal(nextMaintenance(Date.parse("2026-03-28T02:30:00Z")), next);
	assert.equal(nextMaintenance(next), next + 24 * hour);
	const autumn = Date.parse("2026-10-25T02:30:00Z");
	assert.equal(nextMaintenance(autumn - 25 * hour), autumn);
	assert.equal(nextMaintenance(autumn - 1), autumn);
	assert.equal(nextMaintenance(autumn), autumn + 24 * hour);
});

test("boot without policy leaves maintenance due, and a request starts one deferred catch-up", async t => {
	t.mock.timers.enable({ apis: ["Date"], now: boot });
	const client = fetch;
	const pending = Promise.withResolvers<Response>();
	const gateway = t.mock.method(globalThis, "fetch", () => pending.promise);
	const scheduler = startMaintenance();
	t.after(scheduler.stop);
	assert.ok(!existsSync(record));
	const server = createServer(guarded(async () => assert.fail(), scheduler.check));
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	t.after(() => { server.close(); });
	const url = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
	// Even while policy is unavailable, the guard must finish without waiting for maintenance.
	assert.equal((await client(url)).status, 401);
	await setImmediate();
	scheduler.check();
	assert.equal(gateway.mock.callCount(), 1);
	assert.ok(!existsSync(record));
	pending.resolve(Response.json(doc));
	await ensurePolicy();
	await setImmediate();
	assert.equal(Number(readFileSync(record, "utf8")), boot);
});

test("boot persists successful work, skips an already covered day, and catches up after missed days", t => {
	t.mock.timers.enable({ apis: ["Date"], now: boot });
	Object.assign(globalThis, { __uuaisPolicy: doc });
	const file = join(directory("tmp"), "orphan");
	writeFileSync(file, "");
	utimesSync(file, new Date(boot - 299_999), new Date(boot - 299_999));
	startMaintenance().stop();
	assert.equal(Number(readFileSync(record, "utf8")), boot);
	assert.ok(existsSync(file));
	t.mock.timers.tick(hour);
	startMaintenance().stop();
	assert.equal(Number(readFileSync(record, "utf8")), boot);
	assert.ok(existsSync(file));
	t.mock.timers.tick(48 * hour);
	startMaintenance().stop();
	assert.equal(Number(readFileSync(record, "utf8")), Date.now());
	assert.ok(!existsSync(file));
});

test("the one-hour cap detects suspended wall time and re-arms for the next exact deadline", async t => {
	let now = boot;
	t.mock.method(Date, "now", () => now);
	t.mock.timers.enable({ apis: ["setTimeout"] });
	t.mock.method(globalThis, "fetch", async () => Response.json(doc));
	Object.assign(globalThis, { __uuaisPolicy: doc });
	const scheduler = startMaintenance();
	t.after(scheduler.stop);
	now = next - 100;
	t.mock.timers.tick(hour - 1);
	assert.equal(Number(readFileSync(record, "utf8")), boot);
	t.mock.timers.tick(1);
	now = next;
	t.mock.timers.tick(99);
	await setImmediate();
	assert.equal(Number(readFileSync(record, "utf8")), boot);
	t.mock.timers.tick(1);
	await setImmediate();
	assert.equal(Number(readFileSync(record, "utf8")), next);
	now += 26 * hour;
	t.mock.timers.tick(hour);
	await setImmediate();
	assert.equal(Number(readFileSync(record, "utf8")), now);
});
