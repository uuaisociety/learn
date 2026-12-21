/**
 * UUAIS hosted themes: the uuais.com palette ("The Frosted Society Notebook",
 * uuais/DESIGN.md) as two built-in themes. Hosted builds list them first and
 * use them as the default; desktop builds never see them.
 *
 * The theme system takes #hex, so each color is the sRGB form of the
 * uuais.com oklch token. The gateway's pages (gateway/web/src/uuais-tokens.css)
 * use the same tokens in oklch; keep both in step.
 *
 *   Paper (light)             Ink (dark)
 *   paper   oklch(.983 .004 95)  #faf9f6   oklch(.155 .012 265) #0a0c11
 *   card    oklch(1 0 0)         #ffffff   oklch(.205 .014 265) #14171e
 *   ink     oklch(.18 .012 265)  #0f1217   oklch(.96 .003 95)   #f2f2ef
 *   muted   oklch(.505 .014 265) #61656d   oklch(.665 .016 265) #8f949e
 *   hairline ink 12% on paper    #dedddb   white 11% on paper   #25272b
 *   red     oklch(.565 .208 27.5) #d52726  oklch(.635 .212 27.5) #f0423a
 *   success oklch(.5 .11 155)    #1e7546   oklch(.76 .14 155)   #5ccb89
 *   warning oklch(.54 .12 65)    #9d5d03   oklch(.8 .13 80)     #e9b452
 *
 * The One-Ink Rule: bold, italic and code stay the text color. Society Red is
 * the accent (focus, toggles, selection) and the error color, as on uuais.com.
 * Every text color meets WCAG 2.2 AA (4.5:1) on its page and card.
 */

import type { Theme, ThemeMode } from "./themes.ts";

export const UUAIS_PAPER_ID = "uuais-paper";
export const UUAIS_INK_ID = "uuais-ink";

export const UUAIS_THEMES: readonly Theme[] = [
	{
		id: UUAIS_PAPER_ID,
		name: "UUAIS Paper",
		mode: "light",
		builtin: true,
		colors: {
			background: "#faf9f6", surface: "#ffffff", border: "#dedddb", text: "#0f1217", textMuted: "#61656d",
			accent: "#d52726", bold: "#0f1217", italic: "#0f1217", code: "#0f1217",
			error: "#d52726", success: "#1e7546", warning: "#9d5d03",
		},
	},
	{
		id: UUAIS_INK_ID,
		name: "UUAIS Ink",
		mode: "dark",
		builtin: true,
		colors: {
			background: "#0a0c11", surface: "#14171e", border: "#25272b", text: "#f2f2ef", textMuted: "#8f949e",
			accent: "#f0423a", bold: "#f2f2ef", italic: "#f2f2ef", code: "#f2f2ef",
			error: "#f0423a", success: "#5ccb89", warning: "#e9b452",
		},
	},
];

/** Hosted builds (LH_HOSTED is inlined by next.config; UUAIS_HOSTED is the server runtime flag). */
export function isHostedBuild(): boolean {
	return process.env.LH_HOSTED === "1" || process.env.UUAIS_HOSTED === "1";
}

/** The cookie the gateway pages and the app keep in step with prefers-color-scheme. */
export const UUAIS_SCHEME_COOKIE = "uuais-scheme";

/** A student who never picked a theme follows the device: Paper by day, Ink by night. */
export function uuaisThemeIdFor(scheme: ThemeMode | null | undefined): string {
	return scheme === "dark" ? UUAIS_INK_ID : UUAIS_PAPER_ID;
}
