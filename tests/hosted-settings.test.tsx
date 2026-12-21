import React, { act } from "react";
import assert from "node:assert/strict";
import { test } from "node:test";
import { AppearanceProvider } from "../components/settings/appearance.tsx";
import { SettingsDialogProvider, useSettingsDialog } from "../components/settings/settings-dialog.tsx";
import { BUILTIN_THEMES, DEFAULT_THEME } from "../src/core/index.ts";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";

test("hosted Settings skips desktop requests and loads the catalog alongside the first dialog read", async () => {
	const previous = process.env.LH_HOSTED;
	process.env.LH_HOSTED = "1";
	const requests: string[] = [];
	const record = Promise.withResolvers<Response>();
	const request: typeof fetch = async input => {
		requests.push(String(input));
		if (String(input) === "/api/settings") return record.promise.then(response => response.clone());
		if (String(input) === "/api/themes") return Response.json({ themes: BUILTIN_THEMES });
		return new Response(null, { status: 403 });
	};
	let open!: ReturnType<typeof useSettingsDialog>["open"];
	function Trigger() {
		open = useSettingsDialog().open;
		return null;
	}
	try {
		const fixture = await mountPluginChrome({ activate() {} },
			<AppearanceProvider initialTheme={DEFAULT_THEME} initialAppearance={undefined}>
				<SettingsDialogProvider><Trigger /></SettingsDialogProvider>
			</AppearanceProvider>, { fetch: request, catalogFetch: request });
		try {
			assert.deepEqual(requests, []);
			await act(async () => open());
			assert.deepEqual(requests, ["/api/settings", "/api/themes"]);
			await act(async () => record.resolve(Response.json({ settings: { version: 1 } })));
			assert.ok(fixture.document.querySelector('[role="dialog"][data-lh-plain] [data-testid="section-appearance"]'));
			await act(async () => open("graph"));
			assert.deepEqual(requests, ["/api/settings", "/api/themes"]);
			await fixture.click(fixture.document.querySelector<HTMLElement>('[data-testid="settings-close"]')!);
			await act(async () => open());
			assert.deepEqual(requests, ["/api/settings", "/api/themes", "/api/settings"]);
		} finally {
			await fixture.close();
		}
	} finally {
		if (previous === undefined) delete process.env.LH_HOSTED;
		else process.env.LH_HOSTED = previous;
	}
});
