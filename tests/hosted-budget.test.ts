import assert from "node:assert/strict";
import { test } from "node:test";
import { budgetRanges, formatHours, recommendedHours } from "../plugins/course-selector/src/budget.ts";
import { composeInstructions } from "../src/agent/teacher-agent.ts";

test("the four choices and the saved recommendation agree across estimates", () => {
	for (const [estimate, label] of [[3, "2–5 h"], [8, "5–10 h"], [15, "10–20 h"], [35, "20–40 h"], [60, "40 h+"]] as const) {
		assert.deepEqual(budgetRanges(estimate).map(formatHours), [estimate < 5 ? "2–5 h" : "5–10 h", "10–20 h", "20–40 h", "40 h+"]);
		assert.equal(formatHours(recommendedHours(estimate)), label);
	}
	for (const boundary of [5, 10, 20, 40]) assert.equal(recommendedHours(boundary)[0], boundary);
	assert.equal(formatHours([12, 12]), "12 h");
});

test("only hosted probing and planning compose their respective budget instructions", () => {
	const prior = process.env.UUAIS_HOSTED;
	try {
		for (const hosted of ["1", "0"]) {
			process.env.UUAIS_HOSTED = hosted;
			for (const role of ["prober", "teacher", "practice"] as const) {
				const prompt = composeInstructions(role);
				assert.equal(prompt.match(/How much time do you want to spend on <course>/g)?.length ?? 0, Number(hosted === "1" && role === "prober"));
				assert.equal(prompt.match(/Planning within the course budget/g)?.length ?? 0, Number(hosted === "1" && role === "teacher"));
				if (hosted === "1" && role === "prober") {
					assert.match(prompt, /\(recommended\)[\s\S]*course_budget[\s\S]*assessment\.summary[\s\S]*probe_done/);
					assert.doesNotMatch(prompt, /with "\(Recommended\)" appended\./);
				}
				if (hosted === "1" && role === "teacher") assert.match(prompt, /before cutting any core outcome.*This map fits about 12/);
			}
		}
	} finally {
		if (prior === undefined) delete process.env.UUAIS_HOSTED;
		else process.env.UUAIS_HOSTED = prior;
	}
});
