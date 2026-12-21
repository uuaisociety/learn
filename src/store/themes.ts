import { hosted } from "../hosted/auth.ts";
import { access, ids, read as readRecord, write } from "../hosted/db.ts";
/**
 * The custom-theme STORE (theme wave, 2026-11-04): `<id>.json` files under
 * config.THEMES_DIR behind the core ThemeStore port. Files are re-validated
 * on read (a hand-edited or truncated file is skipped, never thrown), and
 * ids follow the slug grammar so a crafted id cannot leave the directory.
 */

import fs from "node:fs";
import path from "node:path";
import { THEMES_DIR } from "../../config.ts";
import { removeLeftoverTemps, writeFileAtomicSync } from "./atomic-write.ts";
import type { ThemeStore } from "../core/ports.ts";
import { isBuiltinThemeId, isThemeId, sanitizeThemeFile, type Theme, type ThemeFile } from "../core/themes.ts";

function fileFor(id: string): string {
	return path.join(/* turbopackIgnore: true */ THEMES_DIR, `${id}.json`);
}

function read(id: string): Theme | null {
	if (!isThemeId(id) || isBuiltinThemeId(id)) return null;
	try {
		const theme = sanitizeThemeFile(hosted() ? readRecord("theme", id) : JSON.parse(fs.readFileSync(fileFor(id), "utf-8")));
		return theme ? { ...theme, id, builtin: false } : null;
	} catch {
		return null;
	}
}

/** The disk ThemeStore: one `<id>.json` per imported theme under THEMES_DIR;
 *  unreadable or invalid files are skipped, never thrown. */
export const themeStore: ThemeStore = {
	listThemes(): Theme[] {
		// Reuse one verified lease and read transaction for the whole catalog.
		if (hosted()) return access(() => ids("theme").flatMap(id => read(id) ?? []));
		let names: string[];
		try {
			names = fs.readdirSync(THEMES_DIR);
		} catch {
			return []; // no dir yet = no custom themes
		}
		return names
			.filter((n) => n.endsWith(".json"))
			.map((n) => read(n.slice(0, -".json".length)))
			.filter((t): t is Theme => t !== null)
			.sort((a, b) => a.id.localeCompare(b.id));
	},

	readTheme: read,

	writeTheme(id: string, theme: ThemeFile): void {
		if (!isThemeId(id) || isBuiltinThemeId(id)) throw new Error(`Invalid custom theme id "${id}"`);
		if (hosted()) return write("theme", id, theme);
		fs.mkdirSync(THEMES_DIR, { recursive: true });
		const file: ThemeFile = { name: theme.name, mode: theme.mode, colors: theme.colors };
		writeFileAtomicSync(fileFor(id), `${JSON.stringify(file, null, "\t")}\n`);
	},

	deleteTheme(id: string): void {
		if (!isThemeId(id) || isBuiltinThemeId(id)) return;
		if (hosted()) { access(db => db.prepare("DELETE FROM records WHERE kind='theme' AND id=?").run("theme:" + id)); return; }
		fs.rmSync(fileFor(id), { force: true });
		removeLeftoverTemps(fileFor(id));
	},
};
