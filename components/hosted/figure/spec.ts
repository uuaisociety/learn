import * as z from "zod/mini";
import { parseExpression, type Curve, type Result } from "./expr";

const label = z.string().check(z.trim(), z.minLength(1));
const range = z.tuple([z.number(), z.number()]).check(z.refine(([a, b]) =>
	a < b && Number.isFinite(b - a) && (b - a) / 400 > 0));
const plot = z.object({
	title: label, x: range, y: z.optional(range),
	functions: z.array(z.object({ fn: label, label: z.optional(label) })).check(z.minLength(1), z.maxLength(4)),
	points: z.optional(z.array(z.object({ x: z.number(), y: z.number(), label: z.optional(label) })).check(z.maxLength(12))),
});
const chart = z.object({
	title: label, type: z.enum(["bar", "line"]), yLabel: z.optional(label),
	labels: z.array(label).check(z.minLength(1), z.maxLength(24)),
	series: z.array(z.object({ name: label, data: z.array(z.number()) })).check(z.minLength(1), z.maxLength(4)),
});

export type Range = [number, number];
export type ChartSpec = z.infer<typeof chart>;
export type PlotSpec = Pick<z.infer<typeof plot>, "title" | "x" | "y"> & {
	functions: { fn: string; label: string; evaluate: Curve }[];
	points: NonNullable<z.infer<typeof plot>["points"]>;
};

export function parseFigure(kind: "plot" | "chart", source: string): Result<PlotSpec | ChartSpec> {
	let json: unknown;
	try {
		json = JSON.parse(source);
	} catch {
		return { error: "The figure needs valid JSON." };
	}
	if (kind === "chart") {
		const result = chart.safeParse(json);
		if (!result.success) return { error: "Expected a bar or line chart with 1–24 labels and 1–4 series." };
		const { data } = result;
		if (data.series.some(s => s.data.length !== data.labels.length)) {
			return { error: "Each series needs one number per label." };
		}
		return { value: data };
	}
	const result = plot.safeParse(json);
	if (!result.success) return { error: "Expected increasing axis ranges, 1–4 functions and at most 12 points." };
	const { data } = result;
	const functions: PlotSpec["functions"] = [];
	for (const { fn, label } of data.functions) {
		const parsed = parseExpression(fn);
		if ("error" in parsed) return parsed;
		functions.push({ fn, label: label ?? fn, evaluate: parsed.value });
	}
	return { value: { ...data, functions, points: data.points ?? [] } };
}
