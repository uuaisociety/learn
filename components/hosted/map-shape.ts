import type { GraphSnapshot } from "@/src/core";

/**
 * The loading screen's "last cached shape" (UUAIS loading concept A).
 *
 * Owner rule: the browser may keep ONLY anonymous node coordinates and edges:
 * no labels, no ids, no content, nothing else decrypted. The shape is
 * `{v: 1, n: [x0, y0, x1, y1, …], e: [a0, b0, a1, b1, …]}` with coordinates
 * normalised to [-1, 1] and rounded to 3 decimals, and edges as index pairs
 * into `n`. Node order is shuffled away from the graph's own order (sorted by
 * position), so an index says nothing about which concept it was.
 * The gateway clears it on lock, sign-out, "sign out everywhere" and account
 * deletion. Validation on read lives in boot/paint.ts (kept identical in the
 * gateway).
 */

export const MAP_SHAPE_KEY = "uuais.mapShape";
const MAX_NODES = 64;
const MAX_EDGES = 128;

export interface MapShape {
	v: 1;
	n: number[];
	e: number[];
}

type ShapeInput = Pick<GraphSnapshot, "propositions" | "logicalEdges" | "positions">;

/** Pure: the anonymous shape of a graph snapshot (empty when it has no layout yet). */
export function shapeFromGraph(graph: ShapeInput): MapShape {
	const positions = graph.positions ?? {};
	const placed = graph.propositions.filter(p => {
		const at = positions[p.id];
		return !!at && Number.isFinite(at.x) && Number.isFinite(at.y);
	});
	if (placed.length < 3) return { v: 1, n: [], e: [] };
	const ids = new Set(placed.map(p => p.id));
	const edges = graph.logicalEdges.filter(e => e.from !== e.to && ids.has(e.from) && ids.has(e.to));
	// Keep the best-connected concepts when the map is large: they carry its shape.
	const degree = new Map<string, number>();
	for (const e of edges) {
		degree.set(e.from, (degree.get(e.from) ?? 0) + 1);
		degree.set(e.to, (degree.get(e.to) ?? 0) + 1);
	}
	const kept = placed
		.map(p => p.id)
		.sort((a, b) => (degree.get(b) ?? 0) - (degree.get(a) ?? 0))
		.slice(0, MAX_NODES);
	let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
	for (const id of kept) {
		const { x, y } = positions[id]!;
		minX = Math.min(minX, x); maxX = Math.max(maxX, x);
		minY = Math.min(minY, y); maxY = Math.max(maxY, y);
	}
	const mx = (minX + maxX) / 2;
	const my = (minY + maxY) / 2;
	const half = Math.max(maxX - minX, maxY - minY) / 2 || 1;
	const q = (v: number) => Math.max(-1, Math.min(1, Math.round(v * 1000) / 1000));
	const pts = kept.map(id => ({ id, x: q((positions[id]!.x - mx) / half), y: q((positions[id]!.y - my) / half) }));
	// Index order follows position only, never the graph's id or creation order.
	pts.sort((a, b) => a.y - b.y || a.x - b.x);
	const index = new Map(pts.map((p, i) => [p.id, i]));
	const seen = new Set<string>();
	const e: number[] = [];
	for (const edge of edges) {
		const a = index.get(edge.from);
		const b = index.get(edge.to);
		if (a === undefined || b === undefined) continue;
		const key = a < b ? `${a}:${b}` : `${b}:${a}`;
		if (seen.has(key)) continue;
		seen.add(key);
		e.push(a, b);
		if (e.length >= MAX_EDGES * 2) break;
	}
	return { v: 1, n: pts.flatMap(p => [p.x, p.y]), e };
}

/** Stores the shape for the next unlock. Nothing else is ever written. */
export function writeMapShape(graph: ShapeInput): void {
	try {
		localStorage.setItem(MAP_SHAPE_KEY, JSON.stringify(shapeFromGraph(graph)));
	} catch {
		/* storage full or blocked: the next unlock shows the starter */
	}
}
