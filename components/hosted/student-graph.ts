import type { GraphSnapshot } from "@/src/core";
import { writeMapShape } from "./map-shape";

/**
 * One in-memory read of the student's knowledge graph (GET /api/graph), shared
 * by the recall card and the loading screen's shape. The decrypted snapshot
 * lives only in this page's memory: it is never written to browser storage
 * (only its anonymous shape is, see map-shape.ts). A reload starts empty.
 */
let cached: { at: number; graph: Promise<GraphSnapshot | null> } | null = null;

export function studentGraph(maxAgeMs = 5 * 60_000): Promise<GraphSnapshot | null> {
	if (cached && Date.now() - cached.at < maxAgeMs) return cached.graph;
	const graph = fetch("/api/graph", { credentials: "same-origin", cache: "no-store" })
		.then(response => (response.ok ? (response.json() as Promise<GraphSnapshot>) : null))
		.catch(() => null);
	cached = { at: Date.now(), graph };
	void graph.then(snapshot => {
		if (snapshot) writeMapShape(snapshot);
		else if (cached?.graph === graph) cached = null; // a failed read is retried next time
	});
	return graph;
}

/** Drop the cached read: the tutorial serves its own scripted map while it is
 *  open, and neither map may be shown as the other afterwards. */
export function forgetStudentGraph(): void {
	cached = null;
}
