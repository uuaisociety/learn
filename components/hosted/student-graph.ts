import type { GraphSnapshot } from "@/src/core";
import { MAP_SHAPE_KEY, writeMapShape } from "./map-shape";

/**
 * One in-memory read of the student's knowledge graph (GET /api/graph), shared
 * by the recall card and the loading screen's shape. The decrypted snapshot
 * lives only in this page's memory: it is never written to browser storage
 * (only its anonymous shape is, see map-shape.ts). A reload starts empty.
 */
const OWNER_KEY = "uuais.mapOwner";
let cached: { owner: string | null; at: number; graph: Promise<GraphSnapshot | null> } | null = null;
let generation = 0;
let scriptedReaders = 0;

function ownerId() {
	try {
		return localStorage.getItem(OWNER_KEY);
	} catch {
		return null;
	}
}

// An extraction changed the map. Let the next consumer refresh it without
// starting a background fetch or interrupting an in-flight read.
export function expireStudentGraph() {
	if (cached) cached.at = 0;
}

function invalidate() {
	generation++;
	cached = null;
}

// A gateway tab can clear the map and reclaim it for the same account before
// this fetch finishes. Also drop the snapshot when leaving for the gateway.
if (typeof window !== "undefined") {
	window.addEventListener("pagehide", invalidate);
	window.addEventListener("storage", event => {
		if (event.key === null || event.key === OWNER_KEY || (event.key === MAP_SHAPE_KEY && event.newValue === null))
			invalidate();
	});
}

export function studentGraph(maxAgeMs = 5 * 60_000): Promise<GraphSnapshot | null> {
	const owner = ownerId();
	if (cached && cached.owner === owner && Date.now() - cached.at < maxAgeMs) return cached.graph;
	const request = ++generation;
	const graph = fetch("/api/graph", { credentials: "same-origin", cache: "no-store" })
		.then(response => (response.ok ? (response.json() as Promise<GraphSnapshot>) : null))
		.catch(() => null)
		.then(snapshot => {
			if (generation !== request) return null;
			if (!snapshot || owner !== ownerId()) {
				cached = null;
				return null;
			}
			if (owner && !scriptedReaders) writeMapShape(snapshot);
			return snapshot;
		});
	cached = { owner, at: Date.now(), graph };
	return graph;
}

/** The tour supplies a scripted graph. Never publish its shape or restore a
 * stale copy over a concurrent lock, sign-out or account change in another tab. */
export function beginScriptedGraph() {
	invalidate();
	scriptedReaders++;
	return () => {
		scriptedReaders--;
		invalidate();
	};
}
