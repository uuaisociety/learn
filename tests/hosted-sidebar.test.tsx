import React from "react";
import assert from "node:assert/strict";
import { test } from "node:test";
import { PathnameContext, SearchParamsContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime.js";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";
import { SidebarProvider, useSidebar } from "../components/sidebar.tsx";

(globalThis as Record<string, unknown>).React = React;
process.env.LH_HOSTED = "1";

function Toggle() {
	const { open, toggle } = useSidebar();
	return <button onClick={toggle}>{open ? "open" : "closed"}</button>;
}

test("a hosted phone closes the sidebar on navigation without changing the saved preference", async () => {
	const view = (path: string, query = "") => <PathnameContext.Provider value={path}>
		<SearchParamsContext.Provider value={new URLSearchParams(query)}>
			<SidebarProvider><Toggle /></SidebarProvider>
		</SearchParamsContext.Provider>
	</PathnameContext.Provider>;
	let saved = "1";
	const fixture = await mountPluginChrome({ activate() {} }, view("/"), {
		prepareDom({ window }) {
			Object.defineProperty(window, "localStorage", { configurable: true, value: {
				getItem: () => saved, setItem: (_key: string, value: string) => { saved = value; },
			} });
			Object.defineProperty(window, "matchMedia", { configurable: true, value: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }) });
		},
	});
	try {
		const toggle = fixture.document.querySelector("button")!;
		assert.equal(toggle.textContent, "closed");
		for (const destination of [view("/chat/new"), view("/chat/new", "mode=practice"), view("/courses")]) {
			await fixture.click(toggle);
			assert.equal(toggle.textContent, "open");
			await fixture.render(destination);
			assert.equal(toggle.textContent, "closed");
		}
		assert.equal(saved, "1");
	} finally { await fixture.close(); }
});
