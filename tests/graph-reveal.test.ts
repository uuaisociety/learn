/** The timing of the tour's map reveal (components/graph-reveal.ts). */
import assert from "node:assert/strict";
import { test } from "node:test";
import { easeOut, popOut, REVEAL_STEP_MS, revealSchedule } from "../components/graph-reveal.ts";

test("ideas arrive after the ones they build on, one step apart", () => {
	const at = revealSchedule(["blue", "short", "arg_1"], [
		{ from: "air", to: "arg_1" }, { from: "arg_1", to: "short" }, { from: "short", to: "blue" },
	]);
	assert.deepEqual([...at], [["arg_1", 0], ["short", REVEAL_STEP_MS], ["blue", 2 * REVEAL_STEP_MS]]);
});

test("a loop still brings every idea in", () => {
	assert.deepEqual([...revealSchedule(["a", "b"], [{ from: "a", to: "b" }, { from: "b", to: "a" }, { from: "a", to: "a" }]).keys()], ["a", "b"]);
	assert.equal(revealSchedule([], []).size, 0);
});

test("easing starts at nothing and ends at full size, whatever the clock says", () => {
	for (const ease of [easeOut, popOut]) {
		assert.ok(Math.abs(ease(-1)) < 1e-9 && Math.abs(ease(0)) < 1e-9);
		assert.equal(ease(1), 1);
		assert.equal(ease(9), 1);
	}
	assert.ok(popOut(0.8) > 1, "a little past full size before it settles");
});
