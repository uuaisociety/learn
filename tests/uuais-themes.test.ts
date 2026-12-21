/**
 * UUAIS hosted themes (src/core/uuais-themes.ts): hosted builds list UUAIS
 * Paper and Ink first and default to them; desktop builds never see them.
 * Every text color meets WCAG 2.2 AA on its page and card.
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { describe, it } from "node:test";

process.env.LH_HOSTED = "1";
const { BUILTIN_THEMES, DEFAULT_THEME, FACTORY_SETTINGS, resolveTheme } = await import("../src/core/index.ts");
const { UUAIS_THEMES, UUAIS_INK_ID, UUAIS_PAPER_ID, uuaisThemeIdFor } = await import("../src/core/uuais-themes.ts");

function luminance(hex: string): number {
	const [r, g, b] = [1, 3, 5].map((i) => {
		const c = parseInt(hex.slice(i, i + 2), 16) / 255;
		return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
	});
	return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}
function contrast(a: string, b: string): number {
	const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
	return (hi! + 0.05) / (lo! + 0.05);
}

describe("UUAIS themes in hosted builds", () => {
	it("lists Paper and Ink first, so the fallback theme is UUAIS Paper", () => {
		assert.deepEqual(BUILTIN_THEMES.slice(0, 2).map((t) => t.id), [UUAIS_PAPER_ID, UUAIS_INK_ID]);
		assert.equal(DEFAULT_THEME.id, UUAIS_PAPER_ID);
		assert.equal(resolveTheme("gone").id, UUAIS_PAPER_ID);
		assert.ok(BUILTIN_THEMES.some((t) => t.id === "default"), "upstream presets stay available");
	});

	it("follows the device scheme when no theme is chosen", () => {
		assert.equal(uuaisThemeIdFor("dark"), UUAIS_INK_ID);
		assert.equal(uuaisThemeIdFor("light"), UUAIS_PAPER_ID);
		assert.equal(uuaisThemeIdFor(undefined), UUAIS_PAPER_ID);
	});

	it("defaults to sans titles, a reading measure and semibold headings", () => {
		assert.equal(FACTORY_SETTINGS.appearance.sessionNameSerif, false);
		assert.equal(FACTORY_SETTINGS.appearance.transcriptMaxWidth, 46);
		assert.equal(FACTORY_SETTINGS.appearance.mdRendering.headingWeight, 600);
	});

	for (const theme of UUAIS_THEMES) {
		it(`${theme.name}: text colors reach 4.5:1 on the page and on cards`, () => {
			const c = theme.colors;
			for (const ground of [c.background, c.surface]) {
				for (const key of ["text", "textMuted", "bold", "italic", "code", "error", "success", "warning", "accent"] as const) {
					const ratio = contrast(c[key], ground);
					assert.ok(ratio >= 4.5, `${theme.name} ${key} ${c[key]} on ${ground}: ${ratio.toFixed(2)}`);
				}
			}
		});
	}
});

describe("desktop builds", () => {
	it("keep upstream's presets, Default first, and the upstream factory", () => {
		const env = { ...process.env, LH_HOSTED: "", UUAIS_HOSTED: "" };
		const out = execFileSync(process.execPath, ["--import", "tsx", "-e", `
			const { BUILTIN_THEMES, DEFAULT_THEME, FACTORY_SETTINGS } = await import("./src/core/index.ts");
			console.log(JSON.stringify({ ids: BUILTIN_THEMES.map((t) => t.id), def: DEFAULT_THEME.id, a: FACTORY_SETTINGS.appearance }));
		`], { env, encoding: "utf8" });
		const { ids, def, a } = JSON.parse(out.trim().split("\n").at(-1)!);
		assert.equal(def, "default");
		assert.ok(!ids.some((id: string) => id.startsWith("uuais-")));
		assert.equal(a.sessionNameSerif, true);
		assert.equal(a.transcriptMaxWidth, null);
		assert.equal(a.mdRendering.headingWeight, 900);
	});
});
