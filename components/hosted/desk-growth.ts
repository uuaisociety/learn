import type { GraphSnapshot } from "@/src/core";

type Graph = Pick<GraphSnapshot, "logicalEdges"> & { propositions: { id: string; createdAt: string }[] };

/** No baseline on first visit. Use real connections only, one per new idea. */
export function newConnections(graph: Graph, lastSeen: number, now: number) {
	if (!(lastSeen > 0 && lastSeen < now)) return [];
	const recent = graph.propositions.filter(p => {
		const at = Date.parse(p.createdAt);
		return at > lastSeen && at <= now;
	}).sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
	if (!recent.length) return [];
	const ids = new Set(graph.propositions.map(p => p.id));
	const neighbours = new Map<string, string>();
	for (const { from, to } of graph.logicalEdges) {
		if (from === to || !ids.has(from) || !ids.has(to)) continue;
		// Prefer a premise, falling back to an outgoing edge.
		if (!neighbours.has(from)) neighbours.set(from, to);
		neighbours.set(to, from);
	}
	const lines: { from: string; to: string }[] = [];
	for (const { id } of recent) {
		const from = neighbours.get(id);
		if (!from || lines.some(line => line.from === id && line.to === from)) continue;
		lines.push({ from, to: id });
		if (lines.length === 3) break;
	}
	return lines;
}

export function deskVisit(graph: Graph, now: number) {
	const owner = document.body.dataset.draftScope;
	if (!owner) return [];
	try {
		const key = "uuais.lastSeen:" + owner;
		const lastSeen = Number(localStorage.getItem(key));
		localStorage.setItem(key, String(now));
		return newConnections(graph, lastSeen, now);
	} catch { return []; }
}
