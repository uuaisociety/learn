import assert from "node:assert/strict";
import { test } from "node:test";
import type { PDFPageProxy } from "pdfjs-dist/legacy/build/pdf.mjs";
import { drawsFigure } from "../src/hosted/pdf-figure.ts";

/** A one-page PDF from raw content operators, so each case states exactly what is painted. */
function pdf(content: string) {
	const objects = [
		"<< /Type /Catalog /Pages 2 0 R >>",
		"<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
		"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /XObject << /Im 5 0 R >> >> >>",
		`<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
		"<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8 /Length 1 >>\nstream\n@\nendstream",
	];
	let out = "%PDF-1.4\n";
	const offsets = objects.map((body, i) => {
		const at = out.length;
		out += `${i + 1} 0 obj\n${body}\nendobj\n`;
		return at;
	});
	const xref = out.length;
	out += `xref\n0 6\n0000000000 65535 f \n${offsets.map(o => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
	return new TextEncoder().encode(out + `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
}

async function figure(content: string, minimum?: number) {
	const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
	const task = getDocument({ data: pdf(content), verbosity: 0 });
	try { return await drawsFigure(await (await task.promise).getPage(1) as PDFPageProxy, undefined, minimum); }
	finally { await task.destroy(); }
}

const box = (x: number) => `${x} 100 40 40 re f `;
const cases: [string, string, boolean][] = [
	["nothing", "", false],
	["fraction bars and underlines", Array.from({ length: 30 }, (_, i) => `72 ${100 + i * 20} 60 0.5 re f`).join(" "), false],
	["stroked rules", "72 100 m 500 100 l S 72 100 m 72 400 l S", false],
	["a frame around a question", "50 50 500 600 re S", false],
	["three boxes", box(50) + box(100) + box(150), false],
	["four boxes", box(50) + box(100) + box(150) + box(200), true],
	["a slanted line", "100 100 m 200 180 l S", true],
	["a curve", "100 100 m 120 200 180 200 200 100 c S", true],
	["a small curve, such as an outlined letter", "100 100 m 101 105 104 105 105 100 c S", false],
	["a curve scaled up by its transform", "q 40 0 0 40 0 0 cm 1 1 m 2 3 3 3 4 1 c S Q", true],
	["a curve scaled down by its transform", "q 0.05 0 0 0.05 0 0 cm 100 100 m 120 200 180 200 200 100 c S Q", false],
	["a transform undone before the drawing", "q 0.05 0 0 0.05 0 0 cm Q 100 100 m 120 200 180 200 200 100 c S", true],
	["a picture", "q 200 0 0 150 100 100 cm /Im Do Q", true],
	["a tiny picture", "q 5 0 0 5 100 100 cm /Im Do Q", false],
	["a curve only used for clipping", "100 100 m 120 200 180 200 200 100 c W n", false],
];
for (const [name, content, expected] of cases)
	test(`${name}: ${expected ? "a figure" : "not a figure"}`, async () => assert.equal(await figure(content), expected));

test("a page without text can ask for outlined letters to count", async () =>
	assert.equal(await figure("100 100 m 101 105 104 105 105 100 c S", 1), true));
