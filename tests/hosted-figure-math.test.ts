import assert from "node:assert/strict";
import { test } from "node:test";
import { parseExpression, type Result } from "../components/hosted/figure/expr.ts";
import { parseFigure } from "../components/hosted/figure/spec.ts";
import { samplePlot } from "../components/hosted/figure/sampling.ts";

function unwrap<T>(result: Result<T>): T {
	if ("error" in result) assert.fail(result.error);
	return result.value;
}
const evaluate = (source: string, x = 2) => unwrap(parseExpression(source))(x);
const spec = { title: "Test", x: [-2, 2], functions: [{ fn: "x", label: "y" }] };
function sample(fn: string, x = spec.x, options = {}) {
	const plot = unwrap(parseFigure("plot", JSON.stringify({ ...spec, x, functions: [{ fn }], ...options })));
	assert.ok("functions" in plot);
	return unwrap(samplePlot(plot));
}

test("arithmetic precedence, signed powers and implicit products", () => {
	assert.equal(evaluate("-x^2 + 3*2"), 2);
	assert.equal(evaluate("(-x)^2"), 4);
	assert.equal(evaluate("2^-3^2"), 1 / 512);
	assert.equal(evaluate("8/4/2 - 3 - 1"), -3);
	assert.equal(evaluate("2x + 2(x+1) + (x-1)(x+1)"), 13);
	assert.equal(evaluate("2sin(pi/2)+cos(0)+tan(0)+ln(e)+log(exp(1))+sqrt(4)+abs(-2)"), 9);
	assert.equal(evaluate("1.2e-3 + .5x"), 1.0012);
});

test("unknown code, syntax errors, non-finite literals and oversized expressions return messages", () => {
	for (const source of ["", "Math.sin(x)", "this", "constructor(x)", "x=3", "x;alert(1)", "x[0]", "y", "2**3",
		"x^", "3 4", "sin x", "ln()", "(x", "x)", "1e999", "x!".repeat(5000)]) {
		assert.ok("error" in parseExpression(source), source);
	}
});

test("plot and chart validation enforces numeric ranges, matching lengths and limits", () => {
	const chart = { title: "Test", type: "bar", labels: ["A"], series: [{ name: "s", data: [1] }] };
	const point = { x: 1, y: 3, label: "measurement" };
	const valid = (kind: "plot" | "chart", input: unknown) => "value" in parseFigure(kind, JSON.stringify(input));
	assert.ok(valid("plot", { ...spec, functions: Array(4).fill(spec.functions[0]), points: Array(12).fill(point) }));
	assert.ok(valid("chart", { ...chart, series: Array(4).fill(chart.series[0]) }));
	for (const overrides of [{ x: [1, 1] }, { x: [1, -2] }, { y: [0] }, { functions: [] }, { functions: [{ fn: "q" }] },
		{ functions: Array(5).fill(spec.functions[0]) }, { points: Array(13).fill(point) }, { points: [{ x: "1", y: 2 }] }]) {
		assert.equal(valid("plot", { ...spec, ...overrides }), false);
	}
	for (const overrides of [{ type: "pie" }, { labels: [] }, { series: [] }, { series: Array(5).fill(chart.series[0]) },
		{ labels: ["A", "B"] }, { labels: Array(25).fill("A"), series: [{ name: "s", data: Array(25).fill(1) }] }]) {
		assert.equal(valid("chart", { ...chart, ...overrides }), false);
	}
	assert.ok("error" in parseFigure("plot", "{"));
	assert.ok("error" in parseFigure("chart", JSON.stringify(chart).replace("[1]", "[1e999]")));
});

test("poles on and between samples break paths and leave a useful y range", () => {
	for (const [fn, pole] of [["1/x", 0], ["1/(x-0.123)", 0.123], ["tan(x)", Math.PI / 2]] as const) {
		const { curves, y } = sample(fn);
		assert.ok(curves[0]!.length > 1);
		for (const line of curves[0]!) assert.ok(line.at(-1)![0] < pole || line[0]![0] > pole);
		assert.ok(y[0] > -100 && y[1] < 100);
	}
	assert.deepEqual(sample("sqrt(x)").curves[0]![0]![0], [0, 0]);
	assert.ok(sample("x^2", [-1, 1], { points: [{ x: 0, y: 100 }] }).y[1] > 100);
	assert.deepEqual(sample("x", [-1, 1], { y: [0, 1] }).y, [0, 1]);
});

test("lesson expressions keep their extrema, including large domains and off-centre peaks", () => {
	for (const [fn, x, expected] of [
		["exp(-x^2/(2*0.5^2))/(0.5*sqrt(2*pi))", [-3, 3], 0.79788456],
		["-exp(-((x+1)^2)/0.3) - 0.6*exp(-((x-2)^2)/0.3)", [-4, 4], -1],
		["x*log(x)/(1000*log(1000))", [1000, 10000], 40 / 3],
		["1/(1+exp(-x))", [-10, 10], 0.99995],
		["49.5 + 4.7*x", [1000, 10000], 47049.5],
	] as const) {
		const { y, curves } = sample(fn, [...x]);
		assert.ok(y[0] < expected && y[1] > expected, fn);
		assert.equal(curves[0]!.length, 1);
	}
});
