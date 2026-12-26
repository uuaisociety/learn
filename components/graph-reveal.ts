/**
 * The timing of a map reveal: ideas arrive one after another, in the order they
 * build on each other, and each arrow draws towards the idea it leads to. Used by
 * the hosted tour's map step only; elsewhere the map is drawn at once. DOM-free.
 */

/** Between one idea's arrival and the next one's. */
export const REVEAL_STEP_MS = 420;
/** An arrow drawing towards its idea. */
export const REVEAL_LINE_MS = 380;
/** The idea growing in at the end of its arrow. */
export const REVEAL_NODE_MS = 460;
/** The view gliding to the whole map. */
export const REVEAL_CAMERA_MS = 700;

/** When each new node arrives, in ms from the start. A node waits for the new nodes that lead to it; ties keep the given order. */
export function revealSchedule(fresh: readonly string[], edges: readonly { from: string; to: string }[]): Map<string, number> {
	const left = new Set(fresh);
	const at = new Map<string, number>();
	while (left.size > 0) {
		// A loop has no first idea: take the next one in the given order.
		const next = [...left].find(id => !edges.some(e => e.to === id && e.from !== id && left.has(e.from))) ?? [...left][0]!;
		left.delete(next);
		at.set(next, at.size * REVEAL_STEP_MS);
	}
	return at;
}

export const easeOut = (t: number): number => 1 - (1 - Math.min(Math.max(t, 0), 1)) ** 3;
/** Eases out a little past full size, then settles. */
export const popOut = (t: number): number => {
	const x = Math.min(Math.max(t, 0), 1) - 1;
	return 1 + 2.2 * x ** 3 + 1.2 * x ** 2;
};
