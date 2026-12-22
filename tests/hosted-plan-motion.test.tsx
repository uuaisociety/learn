import React from "react";
import assert from "node:assert/strict";
import { test } from "node:test";
import { blockLayout, chartMeasure } from "../components/plan-layout.ts";


Object.assign(globalThis, { React });
process.env.LH_UUAIS_UI = "1";
const { mountPluginChrome } = await import("./helpers/plugin-chrome.tsx");
const { PlanDiagram } = await import("../components/plan-block.tsx");

for (const lite of [false, true]) test("live plan " + (lite ? "fades on a lite device" : "draws the dependency to the red dot"), async () => {
	const nodes = ["first", "second"].map(title => ({ id: title + lite, title }));
	const edges = [{ from: nodes[0]!.id, to: nodes[1]!.id }];
	const layout = blockLayout(nodes, edges, chartMeasure);
	const view = (current: number) => <PlanDiagram markerId="test" layout={layout} nodes={nodes} edges={edges}
		statusOf={id => id === nodes[current]!.id ? "current" : current ? "visited" : "upcoming"} glowId={nodes[current]!.id} />;
	const fixture = await mountPluginChrome({ activate() {} }, view(0), {
		prepareDom({ window }) {
			Object.defineProperty(window, "matchMedia", { configurable: true, value: () => ({ matches: false }) });
			Object.assign(globalThis, { CSS: { escape: (value: string) => value }, sessionStorage: { getItem: () => lite ? "lite" : null } });
		},
	});
	try {
		await fixture.render(view(1));
		const svg = fixture.document.querySelector('svg[aria-label="Plan diagram"]')!;
		assert.ok(svg.classList.contains(lite ? "step-fade" : "step-advance"));
		assert.equal(!!svg.querySelector("path.step-trail"), !lite);
		assert.ok(svg.querySelector('g.step-finished[data-status="visited"]'));
		assert.ok(svg.querySelector("g.step-arrived [data-plan-dot]"));
		assert.equal(svg.querySelector("[data-plan-glow]"), null);
	} finally {
		await fixture.close();
		Reflect.deleteProperty(globalThis, "CSS");
		Reflect.deleteProperty(globalThis, "sessionStorage");
	}
});
