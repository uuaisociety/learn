import { createHash } from "node:crypto";
import type { CoverageLedger, GraphStore, SourceOrganizationStore } from "../core/ports.ts";
import { emptySourceOrganization, parseSourceOrganization } from "../core/source-organization.ts";
import { emit } from "../core/events.ts";
import type { JsonValue } from "../core/plugin-questions.ts";
import type { NotesSource } from "../core/contracts.ts";
import { access, closeDatabases, ids, read, shred, write } from "./db.ts";
import { metric, policy } from "./policy.ts";
import { currentUid } from "./tenant.ts";

export function sessionInfo(id: string) {
	return access(db => {
		const row = db.prepare("SELECT last_activity_at,pinned FROM records WHERE kind='chat' AND id=?").get("chat:" + id);
		if (!row) return null;
		const sessions = policy()?.sessions;
		const at = (day: number) => new Date(Number(row.last_activity_at) + day * 86_400_000).toISOString();
		const counting = !row.pinned && !!sessions?.expireDays;
		return {
			pinned: !!row.pinned,
			expiresAt: counting ? at(sessions.expireDays) : null,
			// The countdown shows from this day of inactivity (plan §3.2: day 23 of 30).
			warnAt: counting ? at(Math.min(sessions.warnFromDay, sessions.expireDays)) : null,
		};
	});
}

export function removeSession(id: string, completed?: number) {
	if (!access(db => shred(db, id))) return false;
	closeDatabases(currentUid());
	emit("chats-changed", {});
	metric("session_ended", currentUid(), id, completed === undefined ? undefined : { nodes_completed: completed });
	return true;
}

function append(name: string, value: unknown) {
	access(db => write("graph", name, [...read<unknown[]>("graph", name, db) ?? [], value], {}, db));
}
function sources() { return read<NotesSource[]>("graph", "sources") ?? []; }
export const hostedGraph: GraphStore = {
	readNodes: () => read("graph", "nodes") ?? [],
	readChains: () => read("graph", "chains") ?? [],
	readCheckpoints: () => read("graph", "checkpoints") ?? [],
	readPositions: () => read("graph", "positions") ?? {},
	writePositions: value => write("graph", "positions", value),
	appendNode: value => append("nodes", value),
	appendChain: value => append("chains", value),
	appendCheckpoint: value => append("checkpoints", value),
	rewriteLedgers(next) {
		access(db => {
			for (const [name, rows] of Object.entries(next)) if (rows) write("graph", name, rows, {}, db);
		});
	},
	readSources: sources,
	upsertSource(value) {
		const all = sources();
		const existing = all.findIndex(s => s.id === value.id);
		if (existing < 0) all.push(value);
		else all[existing] = { ...value, extractions: all[existing]!.extractions };
		write("graph", "sources", all);
	},
	deleteSources(selected) {
		const all = sources();
		const next = all.filter(s => !selected.has(s.id));
		if (next.length !== all.length) write("graph", "sources", next);
		return all.length - next.length;
	},
	appendSourceUsage(id, usage) {
		const all = sources();
		const source = all.find(s => s.id === id);
		if (!source || source.extractions?.some(e => e.startedAt === usage.startedAt)) return;
		(source.extractions ??= []).push(usage);
		write("graph", "sources", all);
	},
};

export const hostedCoverage: CoverageLedger = {
	read: () => read("graph", "coverage") ?? [],
	append: value => append("coverage", value),
	rewrite: rows => write("graph", "coverage", rows),
};

export const hostedOrganization: SourceOrganizationStore = {
	read: () => read("graph", "organization") ?? emptySourceOrganization(),
	write(value) {
		write("graph", "organization", parseSourceOrganization(value));
		emit("sources-changed", {});
	},
};

// The plugin host remains disabled. Namespaces are host-owned identifiers,
// never filesystem paths or model-generated labels in plaintext columns.
export function pluginRecords<T extends { id: string }>(namespace: string, validate: (v: unknown, id: string) => T) {
	const prefix = createHash("sha256").update(namespace).digest("hex") + ":";
	function recordId(id: string) {
		if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id)) throw new Error("Invalid plugin record id");
		return prefix + id;
	}
	const get = (id: string) => {
		const value = read("plugin", recordId(id));
		return value == null ? null : validate(value, id);
	};
	return {
		get resumeNamespace() { return currentUid() + ":" + prefix; },
		get,
		list: () => ids("plugin").filter(id => id.startsWith(prefix)).map(id => get(id.slice(prefix.length))!),
		save(record: T) { write("plugin", recordId(record.id), validate(JSON.parse(JSON.stringify(record)), record.id)); },
	};
}

// The gateway cannot enable arbitrary desktop plugins. Reviewed, app-bundled
// extensions can be added here and given JSON storage instead of a directory.
const approvedPlugins = new Set<string>();
export function hostedPluginStorage(pluginId: string) {
	if (!approvedPlugins.has(pluginId)) return null;
	return pluginStorage(pluginId);
}

// Host-only storage. Accept even unusual data keys without exposing filenames
// or letting an extension select another plugin's namespace.
export function pluginStorage(pluginId: string) {
	const id = (kind: "data" | "state", key: string) =>
		createHash("sha256").update(JSON.stringify([pluginId, kind, key])).digest("hex");
	return {
		readState: () => read<JsonValue>("plugin", id("state", "")),
		writeState: (value: JsonValue) => write("plugin", id("state", ""), value),
		readData: (key: string) => read<JsonValue>("plugin", id("data", key)),
		writeData: (key: string, value: JsonValue) => write("plugin", id("data", key), value),
	};
}
