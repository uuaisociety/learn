import React, { act } from "react";
import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";

Object.assign(globalThis, { React });
process.env.LH_UUAIS_UI = "1";
process.env.LH_HOSTED = "1";
const { MessageResponse } = await import("../components/ai-elements/message.tsx");
const { MarkdownCode, MarkdownDisplayOnlyContext } = await import("../components/md-blocks.tsx");
const { mountPluginChrome } = await import("./helpers/plugin-chrome.tsx");

const plot = {
	title: "Speed", x: [-2, 2], functions: [{ fn: "x^2", label: "Square" }, { fn: "x", label: "Linear" }],
	points: [{ x: 0, y: 1, label: "Observation" }],
};
const chart = {
	title: "Distances", type: "bar", labels: ["First", "Second"], yLabel: "Metres",
	series: [{ name: "Walk", data: [1, 2] }, { name: "Run", data: [2, 4] }],
};
const fence = (kind: string, value: unknown) => ["```" + kind, JSON.stringify(value), "```"].join("\n");
function render(md: string, streaming = false) {
	return parseHTML(renderToStaticMarkup(<MessageResponse streaming={streaming}>{md}</MessageResponse>)).document;
}

test("lesson plots retain the fence, describe functions and observations, and distinguish lines", () => {
	const md = fence("plot", plot);
	const doc = render(md);
	assert.equal(doc.querySelector("[data-selection-markdown]")?.getAttribute("data-selection-markdown"), md);
	assert.ok(doc.querySelector('[aria-label="Copy figure source"]'));
	const svg = doc.querySelector('svg[role="img"]')!;
	assert.match(svg.getAttribute("aria-label")!, /Speed.*Square = x\^2.*Linear = x.*Observation \(0, 1\)/);
	assert.match(svg.textContent!, /Observation/);
	assert.ok(svg.querySelector("path[stroke-dasharray]"));
	assert.match(doc.querySelector("[data-figure-legend]")!.textContent!, /SquareLinear/);
	assert.doesNotMatch(svg.outerHTML, /NaN|Infinity/);
});

test("bar and line charts include category and value descriptions, axes and legends", () => {
	for (const type of ["line", "bar"]) {
		const doc = render(fence("chart", { ...chart, type }));
		const svg = doc.querySelector('svg[role="img"]')!;
		assert.match(svg.getAttribute("aria-label")!, /Distances.*Metres.*First, Walk 1, Run 2.*Second, Walk 2, Run 4/);
		assert.match(svg.textContent!, /FirstSecond/);
		assert.equal(svg.querySelectorAll(type === "line" ? "polyline" : "g rect").length, type === "line" ? 2 : 4);
		assert.match(doc.querySelector("[data-figure-legend]")!.textContent!, /WalkRun/);
	}
});

test("incomplete figures wait, malformed figures fold the escaped source, passive documents keep code", () => {
	const partial = render("```plot\n{", true);
	assert.ok(partial.querySelector('[aria-busy="true"]'));
	assert.equal(partial.querySelector("details"), null);
	const broken = render("```plot\n<script>bad</script>\n```");
	assert.match(broken.querySelector('[data-streamdown="figure-error"]')!.textContent!, /Couldn't draw this figure/);
	assert.equal(broken.querySelector("details:not([open]) pre")?.textContent?.trim(), "<script>bad</script>");
	assert.equal(broken.querySelector("script"), null);
	const passive = renderToStaticMarkup(<MarkdownCode passive data-block="" className="language-plot">{JSON.stringify(plot)}</MarkdownCode>);
	assert.match(passive, /data-testid="md-code"/);
	assert.doesNotMatch(passive, /md-figure/);
	const display = renderToStaticMarkup(<MarkdownDisplayOnlyContext.Provider value={true}>
		<MarkdownCode data-block="" className="language-plot">{JSON.stringify(plot)}</MarkdownCode>
	</MarkdownDisplayOnlyContext.Provider>);
	assert.match(display, /role="img"/);
	assert.doesNotMatch(display, /role="slider"|data-selection-markdown|md-copy/);
});

test("focus, arrow keys and touch expose the same readings", async () => {
	const mounted = await mountPluginChrome({ activate() {} }, <MessageResponse>{fence("chart", chart)}</MessageResponse>);
	try {
		const slider = () => mounted.document.querySelector<HTMLElement>('[role="slider"]')!;
		async function fire(type: string, props: object) {
			await act(async () => { slider().dispatchEvent(Object.assign(new window.Event(type, { bubbles: true }), props)); });
		}
		await fire("focusin", {});
		assert.match(slider().textContent!, /FirstWalk = 1Run = 2/);
		await fire("keydown", { key: "ArrowRight" });
		assert.match(slider().getAttribute("aria-valuetext")!, /Second, Walk = 2, Run = 4/);
		await fire("pointerdown", { pointerType: "touch", clientX: 4 });
		assert.match(slider().textContent!, /FirstWalk = 1Run = 2/);
		await mounted.render(<MessageResponse>{fence("plot", plot)}</MessageResponse>);
		await fire("keydown", { key: "End" });
		assert.match(slider().textContent!, /x = 2Square = 4Linear = 2Nearest: Observation/);
		await fire("keydown", { key: "ArrowLeft" });
		assert.match(slider().textContent!, /x = 1.99/);
	} finally { await mounted.close(); }
});
