import type { Curve, Result } from "./expr";
import type { PlotSpec, Range } from "./spec";

export const STEPS = 400;
export const at = ([min, max]: Range, fraction: number) => min + (max - min) * fraction;
export const fraction = ([min, max]: Range, n: number) => (n - min) / (max - min);

export function paddedRange(values: number[], zero = false): Range | null {
	let min = Math.min(...values), max = Math.max(...values);
	if (zero) {
		min = Math.min(0, min);
		max = Math.max(0, max);
	}
	const pad = (max - min) * 0.08 || Math.abs(min) * 0.1 || 1;
	const low = zero && min === 0 && max !== 0 ? 0 : min - pad;
	const high = zero && max === 0 && min !== 0 ? 0 : max + pad;
	return Number.isFinite(high - low) && high > low ? [low, high] : null;
}

// Estimate a range for each curve independently. Preserve ordinary extrema,
// but keep a few samples next to a pole from flattening the whole plot.
function extent(samples: number[]): number[] {
	const sorted = samples.filter(Number.isFinite).sort((a, b) => a - b);
	if (!sorted.length) return [];
	const tail = Math.floor(sorted.length * 0.02);
	const low = sorted[tail]!, high = sorted[sorted.length - 1 - tail]!;
	if (low === high) return [sorted[0]!, sorted.at(-1)!];
	const margin = (high - low) / 4;
	return [Math.max(sorted[0]!, low - margin), Math.min(sorted.at(-1)!, high + margin)];
}

type Sample = [x: number, y: number];
type Segments = Sample[][];
function refine(fn: Curve, xs: number[], ys: number[], range: Range): Segments {
	const segments: Segments = [];
	const span = range[1] - range[0];
	let line: Sample[] | undefined;
	function interval(a: number, b: number, ya: number, yb: number, depth: number) {
		if (!Number.isFinite(ya) || !Number.isFinite(yb)) {
			line = undefined;
			return;
		}
		const mid = a + (b - a) / 2;
		const ym = fn(mid);
		const error = Math.abs(ym - (ya / 2 + yb / 2));
		if (!Number.isFinite(ym) || error > span / 600) {
			if (depth < 5 && mid > a && mid < b) {
				interval(a, mid, ya, ym, depth + 1);
				interval(mid, b, ym, yb, depth + 1);
				return;
			}
			// A large unresolved jump is a break, never a line across a pole.
			if (!Number.isFinite(ym) || error > span / 4 || Math.abs(yb - ya) > span / 2) {
				line = undefined;
				return;
			}
		}
		if (!line) {
			line = [[a, ya]];
			segments.push(line);
		}
		line.push([b, yb]);
	}
	for (let i = 1; i < xs.length; i++) interval(xs[i - 1]!, xs[i]!, ys[i - 1]!, ys[i]!, 0);
	return segments;
}

export type SampledPlot = { y: Range; curves: Segments[] };

export function samplePlot(spec: PlotSpec): Result<SampledPlot> {
	const xs = Array.from({ length: STEPS + 1 }, (_, i) => at(spec.x, i / STEPS));
	const samples = spec.functions.map(f => xs.map(f.evaluate));
	const limits = samples.flatMap(extent);
	if (!limits.length) return { error: "No finite values in this interval." };
	const y = spec.y ?? paddedRange([...limits, ...spec.points.map(p => p.y)]);
	if (!y) return { error: "The values are outside the supported range." };
	return { value: { y, curves: spec.functions.map((f, i) => refine(f.evaluate, xs, samples[i]!, y)) } };
}
