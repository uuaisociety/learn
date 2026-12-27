import { AsyncLocalStorage } from "node:async_hooks";
import type { failureInfo } from "./errors.ts";
import { validUid } from "./auth.ts";

interface Tenant {
	uid: string;
	dataKey?: Buffer;
	expiresAt: number;
	release: () => void;
	chatId?: string;
	/** This sign-in has debug mode (src/hosted/debug.ts). Work it starts inherits it. */
	debug?: boolean;
	retry?: { name: string; run: () => Promise<unknown> };
	revoked?: boolean;
	storageError?: ReturnType<typeof failureInfo>;
}
interface State {
	workers: number;
	onIdle?: () => void;
	context: AsyncLocalStorage<Tenant>;
	leases: Map<string, Set<Tenant>>;
	parked: Map<string, Map<string, () => Promise<unknown>>>;
}

// Next's server bundles and the Node entry point must share the same scope.
const shared = globalThis as typeof globalThis & { __uuaisTenant?: State };
const state: State = shared.__uuaisTenant ??= {
	workers: 0, context: new AsyncLocalStorage<Tenant>(), leases: new Map(), parked: new Map(),
};
export const tenant = state.context;

export function currentUid() {
	const uid = tenant.getStore()?.uid;
	if (!validUid(uid)) throw new Error("Missing tenant");
	return uid;
}

export class Locked extends Error {
	constructor() { super("locked"); }
}

export function unlocked() {
	const scope = tenant.getStore();
	// A suspend can advance wall time without advancing the lease timeout.
	if (scope?.dataKey && Date.now() >= scope.expiresAt) scope.release();
	const dataKey = scope?.dataKey;
	if (dataKey?.length !== 32) throw new Locked();
	return { uid: currentUid(), dataKey };
}

// Own the supplied key. Revocation clears the reference as well as the bytes:
// a delayed callback must never encrypt with an all-zero key.
export function lease(uid: string, dataKey: Buffer, maxMs: number, chatId?: string, debug = false) {
	if (!validUid(uid) || dataKey.length !== 32) throw new Locked();
	const scope: Tenant = { uid, dataKey, chatId, debug, expiresAt: Date.now() + maxMs, release };
	const active = state.leases.get(uid) ?? new Set<Tenant>();
	active.add(scope);
	state.leases.set(uid, active);
	function release() {
		clearTimeout(timer);
		scope.dataKey?.fill(0);
		delete scope.dataKey;
		active.delete(scope);
		if (!active.size && state.leases.get(uid) === active) state.leases.delete(uid);
	}
	const timer = setTimeout(release, maxMs).unref();
	return { run: <T>(fn: () => T) => tenant.run(scope, fn), release };
}

export function revoke(uid: string) {
	for (const scope of state.leases.get(uid) ?? []) {
		scope.revoked = true;
		scope.dataKey?.fill(0);
		delete scope.dataKey;
	}
	state.leases.delete(uid);
	state.parked.delete(uid);
	registry.__uuaisState?.delete(uid);
}

// A turn can still be writing its final record after the HTTP ack or
// after its last subscriber disconnects. Wait for settlement, not key expiry.
export function workersIdle() {
	return new Promise<void>(resolve => {
		if (!state.workers) resolve();
		else state.onIdle = resolve;
	});
}

export async function withKey<T>(fn: () => Promise<T>, turn = false, chatId = tenant.getStore()?.chatId) {
	const { uid, dataKey } = unlocked();
	const key = lease(uid, Buffer.from(dataKey), (turn ? 30 : 10) * 60_000, chatId, tenant.getStore()?.debug);
	state.workers++;
	try { return await key.run(fn); }
	finally {
		key.release();
		if (--state.workers === 0) {
			state.onIdle?.();
			delete state.onIdle;
		}
	}
}

// Only queue a restartable operation, never its expired scope or key.
export async function background(name: string, fn: () => Promise<unknown>) {
	const uid = currentUid();
	try { await withKey(fn); }
	catch (err) {
		if (!(err instanceof Locked)) throw err;
		park(uid, name, fn);
	}
}

function park(uid: string, name: string, run: () => Promise<unknown>) {
	if (tenant.getStore()?.revoked) return;
	const queue = state.parked.get(uid) ?? new Map();
	queue.set(name, run);
	state.parked.set(uid, queue);
}

// Idempotent work retries from durable state (e.g. uncovered messages).
// The retry callback captures ids and service functions, never clear records.
export function parkCurrent() {
	const scope = tenant.getStore();
	if (scope?.retry) park(scope.uid, scope.retry.name, scope.retry.run);
}

export function restartable<T>(chatId: string, run: () => Promise<T>, retry: () => Promise<unknown>) {
	if (process.env.UUAIS_HOSTED !== "1") return run();
	return withKey(async () => {
		const scope = tenant.getStore()!;
		scope.retry = { name: "extract:" + chatId, run: retry };
		try { return await run(); }
		finally {
			if (!scope.dataKey) parkCurrent();
			delete scope.retry;
		}
	}, false, chatId);
}

export function resume() {
	const { uid } = unlocked();
	const queue = state.parked.get(uid);
	state.parked.delete(uid);
	for (const [name, fn] of queue ?? []) void background(name, fn).catch(() => {});
}

// Process-wide registries that contain non-chat-scoped data (e.g. extraction
// status) must resolve their owner on each access, including in route bundles.
const registry = globalThis as typeof globalThis & { __uuaisState?: Map<string, Record<string, unknown>> };
export function tenantState<T extends object>(name: string, init: () => T): T {
	const all = registry.__uuaisState ??= new Map();
	const uid = currentUid();
	const entries = all.get(uid) ?? {};
	all.set(uid, entries);
	return (entries[name] ??= init()) as T;
}

export function runDetached<T>(fn: () => Promise<T>, turn = false, chatId?: string) {
	return process.env.UUAIS_HOSTED === "1" ? withKey(fn, turn, chatId) : fn();
}
