import React from "react";
import assert from "node:assert/strict";
import { test } from "node:test";
import { PathnameContext, SearchParamsContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime.js";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";
import { AppShell, SidebarProvider, useSidebar } from "../components/sidebar.tsx";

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

test("the collapsed hosted sidebar removes all of its controls from keyboard navigation", async () => {
	const fixture = await mountPluginChrome({ activate() {} },
		<SearchParamsContext.Provider value={new URLSearchParams()}>
			<SidebarProvider><AppShell><Toggle /></AppShell></SidebarProvider>
		</SearchParamsContext.Provider>, {
			prepareDom({ window }) {
				const resize = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
				Object.assign(globalThis, { ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } });
				Object.defineProperties(window.HTMLElement.prototype, {
					clientHeight: { configurable: true, value: 500 },
					scrollHeight: { configurable: true, value: 500 },
				});
				Object.defineProperty(window, "localStorage", { configurable: true, value: { getItem: () => null, setItem() {} } });
				Object.defineProperty(window, "matchMedia", { configurable: true, value: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }) });
				return () => {
					if (resize) Object.defineProperty(globalThis, "ResizeObserver", resize);
					else Reflect.deleteProperty(globalThis, "ResizeObserver");
					Reflect.deleteProperty(window.HTMLElement.prototype, "clientHeight");
					Reflect.deleteProperty(window.HTMLElement.prototype, "scrollHeight");
				};
			},
			fetch: async () => new Response(null, { status: 503 }),
		});
	try {
		const sidebar = fixture.document.querySelector("aside")!;
		assert.ok(sidebar.hasAttribute("inert"));
		assert.doesNotMatch(sidebar.querySelector('[data-testid="session-search"]')!.className, /placeholder:text-muted-foreground\//);
		const label = [...sidebar.querySelectorAll("span")].find(el => el.textContent === "Sessions")!;
		assert.doesNotMatch(label.className, /text-muted-foreground\//);
		const toggle = [...fixture.document.querySelectorAll("button")].find(b => b.textContent === "closed")!;
		await fixture.click(toggle);
		assert.equal(sidebar.hasAttribute("inert"), false);
		await fixture.click(toggle);
		assert.ok(sidebar.hasAttribute("inert"));
	} finally { await fixture.close(); }
});
