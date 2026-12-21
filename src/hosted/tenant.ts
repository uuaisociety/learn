import { AsyncLocalStorage } from "node:async_hooks";
import { validUid } from "./auth.ts";

interface Tenant { uid: string; dataKey?: Buffer; chatId?: string }
interface State {
	context: AsyncLocalStorage<Tenant>;
	leases: Map<string, Set<Tenant>>;
	parked: Map<string, Map<string, () => Promise<unknown>>>;
}

// Next's server bundles and the Node entry point must share the same scope.
const shared = globalThis as typeof globalThis & { __uuaisTenant?: State };
const state: State = shared.__uuaisTenant ??= {
	context: new AsyncLocalStorage<Tenant>(), leases: new Map(), parked: new Map(),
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
	const dataKey = tenant.getStore()?.dataKey;
	if (dataKey?.length !== 32) throw new Locked();
	return { uid: currentUid(), dataKey };
}

// Own the supplied key. Revocation clears the reference as well as the bytes:
// a delayed callback must never encrypt with an all-zero key.
export function lease(uid: string, dataKey: Buffer, maxMs: number, chatId?: string) {
	if (!validUid(uid) || dataKey.length !== 32) throw new Locked();
	const scope: Tenant = { uid, dataKey, chatId };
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
		scope.dataKey?.fill(0);
		delete scope.dataKey;
	}
	state.leases.delete(uid);
	state.parked.delete(uid);
	registry.__uuaisState?.delete(uid);
}

export async function withKey<T>(fn: () => Promise<T>, turn = false, chatId = tenant.getStore()?.chatId) {
	const { uid, dataKey } = unlocked();
	const key = lease(uid, Buffer.from(dataKey), (turn ? 30 : 10) * 60_000, chatId);
	try { return await key.run(fn); } finally { key.release(); }
}

// Only queue a restartable operation, never its expired scope or key.
export async function background(name: string, fn: () => Promise<unknown>) {
	const uid = currentUid();
	try { await withKey(fn); }
	catch (err) {
		if (!(err instanceof Locked)) throw err;
		const queue = state.parked.get(uid) ?? new Map();
		queue.set(name, fn);
		state.parked.set(uid, queue);
	}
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
