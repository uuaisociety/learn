import assert from "node:assert/strict";
import { test } from "node:test";
import { parseFigure } from "../components/hosted/figure/spec.ts";
import { buildTutorialScript } from "../src/hosted/tutorial-script.ts";
import { composeInstructions } from "../src/agent/teacher-agent.ts";
import { listSourceSegments } from "../src/agent/prompt-segments.ts";

test("hosted teacher composes Graphs once, without desktop job instructions in any role", () => {
	const prior = process.env.UUAIS_HOSTED;
	try {
		process.env.UUAIS_HOSTED = "1";
		const paths = listSourceSegments("teacher").map(s => s.path);
		assert.ok(paths.includes("hosted/50-graphs.md"));
		assert.ok(!paths.includes("teacher/40-jobs.md") && !paths.includes("teacher/50-demos.md"));
		for (const role of ["teacher", "prober", "practice"] as const) {
			const prompt = composeInstructions(role);
			assert.doesNotMatch(prompt, /\b(demo|visual|research)\b/i);
			assert.equal(prompt.match(/^## Graphs /gm)?.length ?? 0, role === "teacher" ? 1 : 0);
			assert.match(prompt, /```mermaid/);
		}
		const teacher = composeInstructions("teacher");
		assert.match(teacher, /```plot — functions/);
		assert.match(teacher, /```chart — categories and measured series/);
		assert.match(teacher, /Compute every point/);
		assert.match(teacher, /At most one figure per message/);
		delete process.env.UUAIS_HOSTED;
		const desktop = composeInstructions("teacher");
		assert.doesNotMatch(desktop, /^## Graphs /m);
		for (const tool of ["demo", "visual", "research"]) assert.ok(desktop.includes("`" + tool + "`"));
	} finally {
		if (prior === undefined) delete process.env.UUAIS_HOSTED;
		else process.env.UUAIS_HOSTED = prior;
	}
});

test("both tour teaching replies plot the two marked wavelengths on the scattering curve", () => {
	for (const replies of Object.values(buildTutorialScript().teaching)) {
		assert.equal(replies.length, 1);
		const message = replies[0]!;
		assert.ok(message.role === "assistant");
		const part = message.content[0]!;
		assert.ok(part.type === "text");
		const matches = [...part.text.matchAll(/```plot\n([\s\S]*?)\n```/g)];
		assert.equal(matches.length, 1);
		const result = parseFigure("plot", matches[0]![1]!);
		assert.ok("value" in result && "functions" in result.value);
		const { x, functions, points } = result.value;
		assert.deepEqual(x, [380, 750]);
		assert.deepEqual(points.map(p => p.label), ["Blue", "Red"]);
		for (const point of points) {
			assert.equal(point.y, (450 / point.x) ** 4);
			assert.equal(functions[0]!.evaluate(point.x), point.y);
		}
	}
});
