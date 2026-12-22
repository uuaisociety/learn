import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { PartOf } from "../components/course-selector";

const parents = ["A", "B", "C", "D", "E"].map(n => ({ ref: `uu:P${n}`, title: { en: `Programme ${n}`, sv: `Program ${n}` } }));
const shell = { go() {} } as never;

test("Part of shows three programmes and hides the rest behind a toggle", () => {
	const html = renderToStaticMarkup(<PartOf shell={shell} parents={parents as never} />);
	for (const n of ["A", "B", "C"]) assert.match(html, new RegExp(`Programme ${n}`));
	assert.doesNotMatch(html, /Programme D|Programme E/);
	assert.match(html, /\+2 more/);
});

test("Part of lists every programme when there are three or fewer", () => {
	const html = renderToStaticMarkup(<PartOf shell={shell} parents={parents.slice(0, 3) as never} />);
	assert.match(html, /Programme C/);
	assert.doesNotMatch(html, /more|Show fewer/);
});
