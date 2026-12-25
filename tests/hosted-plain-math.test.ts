/** Statements saved without dollar signs are still drawn as math; ordinary sentences stay as they are. */
import assert from "node:assert/strict";
import { test } from "node:test";
import katex from "katex";
import { plainMath } from "../lib/plain-math.ts";

test("formulas in a plain statement become LaTeX that KaTeX accepts", () => {
	const cases: [string, string][] = [
		["For the problem min f(x) subject to g_i(x)=0 and h_j(x)≤0, the Lagrangian is L(x,λ,µ)=f(x)+Σ_i λ_i g_i(x)+Σ_j µ_j h_j(x), with multipliers λ_i and µ_j.",
			"For the problem $\\min f(x)$ subject to $g_i(x)=0$ and $h_j(x)\\le 0$, the Lagrangian is $L(x,\\lambda,\\mu)=f(x)+\\sum_i \\lambda_i g_i(x)+\\sum_j \\mu_j h_j(x)$, with multipliers $\\lambda_i$ and $\\mu_j$."],
		["A point is on the circle if x^2 + y^2 = 1 holds.", "A point is on the circle if $x^2 + y^2 = 1$ holds."],
		["f'(x)=0 is necessary (but f(x) may vary).", "$f'(x)=0$ is necessary (but $f(x)$ may vary)."],
		["The speed is at most x_max = 10.", "The speed is at most $x_{\\text{max}} = 10$."],
	];
	for (const [plain, expected] of cases) {
		assert.equal(plainMath(plain), expected);
		for (const [, tex] of expected.matchAll(/\$([^$]+)\$/g)) katex.renderToString(tex!, { throwOnError: true, strict: false });
	}
});

test("words, code, links and existing LaTeX are left alone", () => {
	for (const text of [
		"The learning_rate parameter (see fig_2) sets the step size.", "If n > 30 then the mean is roughly normal.", "Water boils at 100 °C (at 1 atm), e.g. in a pan.",
		"$x$ is written x_i", "Call `f(x)` first", "See https://example.org/a_b?x=1", "Plan A = plan B in cost.", "Either (a) or (b), and/or both.", "The set {x : x>0} is open.", "",
	]) assert.equal(plainMath(text), text);
});
