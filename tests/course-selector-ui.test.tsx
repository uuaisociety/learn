/** The hosted Course selector page, end to end: the real component, its requests
 *  answered by the real hosted handler and the student's sealed record. */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { parseHTML } from "linkedom";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import { installModalDom } from "./modal-dom.ts";

const root = mkdtempSync(join(tmpdir(), "lh-course-selector-ui-"));
Object.assign(process.env, {
	UUAIS_HOSTED: "1", LH_HOSTED: "1", UUAIS_DATA_DIR: join(root, "volume"),
	UUAIS_ATLAS_DIR: join(import.meta.dirname, "..", "plugins", "course-selector", "tests", "fixtures", "atlas"),
	LH_DATA_DIR: join(root, "legacy"), LH_AUTH_FILE: join(root, "auth.json"),
});
const dom = parseHTML("<!doctype html><html><body></body></html>");
// React decides at load whether the DOM has input events: load it after this setup.
Object.defineProperty(dom.document, "oninput", { configurable: true, value: null });
Object.assign(globalThis, { window: dom.window, document: dom.document, Element: dom.window.Element,
	HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true });
const restoreDom = installModalDom(dom);
dom.window.HTMLElement.prototype.scrollIntoView = function () {};
const stored = new Map<string, string>();
const sessionStorage = { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => void stored.set(k, v), removeItem: (k: string) => void stored.delete(k) };
Object.assign(globalThis, { sessionStorage });

const { createRoot } = await import("react-dom/client");
const { lease } = await import("../src/hosted/tenant.ts");
const { coursesRequest, readCourses } = await import("../src/hosted/courses.ts");
const { atlas } = await import("../src/hosted/atlas.ts");
const { stores } = await import("../src/server/index.ts");
const { InteractionLayersProvider } = await import("../components/interaction-layers.tsx");
const { ServerEventsProvider } = await import("../components/server-events.tsx");
const { CourseSelectorScreen, openingMessage, courseSessionTitle } = await import("../components/course-selector.tsx");

const key = randomBytes(32);
function as<T>(fn: () => T) {
	const scope = lease("alice", Buffer.from(key), 30_000);
	return scope.run(async () => { try { return await fn(); } finally { scope.release(); } });
}
const originalFetch = globalThis.fetch;
globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
	const path = String(url);
	const courses = /^\/api\/hosted\/courses\/(\w+)$/.exec(path);
	if (courses) return as(() => coursesRequest(new Request("http://app" + path, init), courses[1]!));
	if (path === "/api/chats" && init?.method === "POST")
		return as(() => Response.json({ id: stores.chatStore.createChat(JSON.parse(String(init.body)).title).id }));
	return new Response(null, { status: 404 });
}) as typeof fetch;
after(() => {
	globalThis.fetch = originalFetch;
	restoreDom();
	rmSync(root, { recursive: true, force: true });
});

const text = () => document.body.textContent ?? "";
async function until(what: string, check: () => boolean) {
	for (let i = 0; i < 200; i++) {
		if (check()) return;
		await act(async () => { await delay(10); });
	}
	assert.fail(`timed out waiting for ${what}: ${text().slice(0, 400)}`);
}
function button(label: string | RegExp): HTMLElement {
	const found = [...document.querySelectorAll<HTMLElement>("button")].find(b => typeof label === "string" ? b.textContent?.trim() === label : label.test(b.textContent ?? ""));
	assert.ok(found, `button ${label}`);
	return found;
}
const click = (target: HTMLElement) => act(async () => { target.click(); });
async function change(target: HTMLInputElement | HTMLSelectElement, value: string, event = "input") {
	// Bypass React's value tracker on the element, as a browser edit does.
	let proto = Object.getPrototypeOf(target);
	while (proto && !Object.getOwnPropertyDescriptor(proto, "value")) proto = Object.getPrototypeOf(proto);
	await act(async () => {
		target.focus();
		const setter = proto && Object.getOwnPropertyDescriptor(proto, "value")?.set;
		if (setter) setter.call(target, value);
		// linkedom derives a select's value from its selected option.
		else for (const option of target.querySelectorAll("option")) option.toggleAttribute("selected", option.value === value);
		target.dispatchEvent(new dom.window.Event(event, { bubbles: true }));
	});
}

it("searches, adds a course, marks an outcome, starts a linked lesson, in English only", async () => {
	await atlas();
	const pushed: string[] = [];
	const router = { bfcacheId: "fixture", back() {}, forward() {}, refresh() {}, hmrRefresh() {}, push(href: string) { pushed.push(href); }, replace() {}, async prefetch() {} };
	const host = document.createElement("div");
	document.body.append(host);
	const reactRoot = createRoot(host);
	let resync!: () => void;
	await act(async () => {
		reactRoot.render(<AppRouterContext.Provider value={router}>
			<InteractionLayersProvider><ServerEventsProvider connect={() => ({ close() {}, onOpen(cb) { resync = cb; }, onEvent() {} })}>
				<CourseSelectorScreen />
			</ServerEventsProvider></InteractionLayersProvider>
		</AppRouterContext.Provider>);
	});
	await until("the source line", () => text().includes("Official syllabi from course-atlas: 3 courses at 1 institution, 3 school syllabi."));
	assert.equal(document.querySelector("h1")?.textContent, "My courses");
	assert.doesNotMatch(text(), /Course selector/);
	assert.match(text(), /Search for a course you take and choose Add to my courses\./);
	assert.match(text(), /Course data: course-atlas, CC BY-SA 4\.0; source: UU syllabi\./);

	await change(document.querySelector<HTMLInputElement>('input[type="search"]')!, "TKT2Y");
	await until("programme result", () => text().includes("TKT2Y"));
	await click(button(/TKT2Y/));
	await until("programme page", () => text().includes("Plan for Autumn 2026"));
	assert.match(text(), /Semester 2.*Period 4, 3.*Single Variable Calculus.*1MA013 · 10 hp.*Compulsory/);
	assert.match(text(), /Programme/);
	assert.ok(document.querySelector('a[href*="uu.se"]'));
	assert.doesNotMatch(text(), /Study|Practise|Start here|Add to my courses/);
	await click(button("Single Variable Calculus"));
	await until("course in a programme", () => text().includes("Part of Master's Programme in Chemical Engineering"));
	await click(button(/^← Back$/));
	await until("programme after back", () => text().includes("Plan for Autumn 2026"));
	await click(button(/^← Back$/));
	await until("search", () => !!document.querySelector('input[type="search"]'));

	await change(document.querySelector<HTMLInputElement>('input[type="search"]')!, "envariabel");
	await until("a search hit", () => /1MA013 · /.test(text()));
	const search = document.querySelector<HTMLInputElement>('input[type="search"]')!;
	await change(search, "different");
	assert.doesNotMatch(text(), /1MA013 · /);
	await change(search, "envariabel");
	await until("the current query's hit", () => /1MA013 · /.test(text()));
	await click(button(/1MA013 · /));
	assert.equal(document.activeElement, button(/^← Back$/));
	await until("the course page", () => /Learning outcomes · 0 of \d+ demonstrated/.test(text()));
	const total = Number(/Learning outcomes · 0 of (\d+) demonstrated/.exec(text())![1]);
	assert.ok(total > 0);
	assert.equal(document.querySelector("h1")?.textContent, "My courses");
	assert.equal(document.querySelector('[aria-label="Outcomes demonstrated"]')?.getAttribute("aria-valuenow"), "0");

	// A failed mutation must be visible even when the previous state is still loaded.
	const request = globalThis.fetch;
	try {
		globalThis.fetch = async () => Response.json({ error: "private proxy detail" }, { status: 503 });
		await click(button("Add to my courses"));
		assert.equal(document.querySelector('[role="alert"]')?.textContent, "Something went wrong. Try again in a moment.");
		globalThis.fetch = async () => { throw new Error("private network error"); };
		await click(button("Add to my courses"));
		assert.doesNotMatch(text(), /private/);

		// Hold a reconnect's pre-enrolment state until the new enrolment has rendered.
		const stale = await request("/api/hosted/courses/state");
		const pending = Promise.withResolvers<Response>();
		globalThis.fetch = () => pending.promise;
		await act(async () => resync());
		globalThis.fetch = request;
		await click(button("Add to my courses"));
		await until("the enrolment", () => text().includes("Remove from my courses"));
		assert.equal(document.querySelector('[role="alert"]'), null);
		await act(async () => pending.resolve(stale));
		assert.ok(button("Remove from my courses"));
	} finally {
		globalThis.fetch = request;
	}
	const enrolment = await as(() => readCourses().enrolments);
	assert.deepEqual(enrolment.map(e => e.ref), ["se/uu/1MA013"]);

	assert.equal([...document.querySelectorAll("button")].filter(b => b.textContent === "Start here").length, 1);
	assert.doesNotMatch(text(), /I know this/);
	const actions = document.querySelector<HTMLElement>('[aria-label="Actions for LO1"]')!;
	await act(async () => { actions.dispatchEvent(Object.assign(new dom.window.Event("keydown", { bubbles: true }), { key: "ArrowDown" })); });
	assert.equal(document.activeElement, button("I know this"));
	await act(async () => { button("I know this").dispatchEvent(Object.assign(new dom.window.Event("keydown", { bubbles: true }), { key: "Escape" })); });
	assert.equal(document.activeElement, actions);
	assert.equal(document.querySelector('[role="menu"]'), null);
	await click(actions);
	await click(button("I know this"));
	await until("the mark", () => text().includes(`Learning outcomes · 1 of ${total} demonstrated`));
	assert.equal(document.querySelector('[aria-label="Outcomes demonstrated"]')?.getAttribute("aria-valuenow"), "1");
	await click(actions);
	assert.ok(button("Undo"));
	await click(actions);

	await click(button(/^← Back$/));
	assert.equal(document.activeElement, document.querySelector('input[type="search"]'));
	// As in the plugin, the search is kept when going back; clearing it shows My courses.
	await until("the kept search", () => /1MA013 · /.test(text()));
	await change(document.querySelector<HTMLInputElement>('input[type="search"]')!, "");
	await until("my course with progress", () => text().includes(`1 of ${total} outcomes demonstrated`));
	await click(button(new RegExp(enrolment[0]!.title)));
	await until("the course page again", () => text().includes("Remove from my courses"));

	// Cancel during creation. Even a server that ignores abort cannot navigate or hand off a prompt.
	await click(button("Study"));
	const creation = Promise.withResolvers<Response>();
	try {
		globalThis.fetch = () => creation.promise;
		await click(button("Start lesson"));
		await click(button("Cancel"));
		await act(async () => creation.resolve(Response.json({ id: "abandoned" })));
		assert.equal(pushed.length, 0);
		assert.equal(stored.has("lh.openingPrompt.abandoned"), false);
	} finally { globalThis.fetch = request; }

	await click(button("Start here"));
	const textarea = await (async () => { await until("the start dialog", () => !!document.querySelector("textarea")); return document.querySelector("textarea")!; })();
	const term = enrolment[0]!.term;
	// linkedom has no textarea value; React's initial value is kept as defaultValue.
	const draft = textarea.value || (textarea as { defaultValue?: string }).defaultValue || "";
	assert.match(draft, /Focus on learning outcome LO2:/);
	assert.ok(draft.includes("[atlas:se/uu/1MA013@" + term + "]"));
	try {
		globalThis.fetch = async () => Response.json({ error: { code: "uuais_storage", message: "private details" } }, { status: 500 });
		await click(button("Start lesson"));
		assert.equal(document.querySelector('[role="alert"]')?.textContent, "We couldn't save your work. Please try again later.");
		assert.equal(pushed.length, 0);
	} finally { globalThis.fetch = request; }
	await click(button("Start lesson"));
	await until("the lesson to open", () => pushed.length === 1);
	const sessionId = pushed[0]!.slice("/chat/".length);
	const link = await as(() => readCourses().sessions[sessionId]);
	assert.equal(await as(() => stores.chatStore.getChat(sessionId)?.title), enrolment[0]!.title + " · " + draft.split("LO2: ")[1]);
	assert.match(JSON.parse(stored.get("lh.openingPrompt." + sessionId)!).text, /^I'm studying .+ \(1MA013\)/);
	assert.equal(link?.ref, "se/uu/1MA013");
	assert.equal(link?.term, term);

	// English only (owner, 2026-12-21): no language switch, and the attribution names the university as UU.
	assert.equal(document.querySelector('select[aria-label="Language"]'), null);
	assert.ok(!text().includes("Uppsala University"));
	await act(async () => { reactRoot.unmount(); });
	host.remove();
});

it("course titles use the outcome only when one is selected", () => {
	assert.equal(courseSessionTitle({ title: "Calculus" }), "Calculus");
	assert.equal(courseSessionTitle({ title: "Calculus", focus: { id: "LO2", text: "Find limits" } }), "Calculus · Find limits");
});

it("opening messages match the plugin's wording", () => {
	const subject = { ref: "se/uu/1MA013", term: "2025-HT", code: "1MA013", title: "Single Variable Calculus", school: false };
	assert.equal(openingMessage(subject, "practice"),
		"Give me practice problems in Single Variable Calculus (1MA013) based on the syllabus's learning outcomes valid from autumn 2025. [atlas:se/uu/1MA013@2025-HT]");
	assert.equal(openingMessage({ ...subject, term: null, code: "MATE1C00X", title: "Matematik nivå 1c", school: true, ref: "se/skolverket/MATE1C00X" }, "teaching"),
		"I'm studying Matematik nivå 1c (MATE1C00X). Help me learn its central content and reach its grading criteria. [atlas:se/skolverket/MATE1C00X]");
	assert.equal(openingMessage({ ...subject, focus: { id: "LO2", text: "solve equations" } }, "teaching"),
		"I'm studying Single Variable Calculus (1MA013). Help me learn it according to the syllabus valid from autumn 2025. [atlas:se/uu/1MA013@2025-HT]\nFocus on learning outcome LO2: solve equations");
});

it("opens a transcript fragment at its syllabus version and removes the fragment", async () => {
	const router = { bfcacheId: "fixture", back() {}, forward() {}, refresh() {}, hmrRefresh() {}, push() {}, replace() {}, async prefetch() {} };
	const host = document.createElement("div");
	document.body.append(host);
	const reactRoot = createRoot(host);
	const location = new URL("https://example.org/courses#atlas=se%2Fuu%2F1MA013%402022-HT");
	const saved = ["location", "history"].map(key => [key, Object.getOwnPropertyDescriptor(window, key)] as const);
	Object.defineProperties(window, {
		location: { configurable: true, value: location },
		history: { configurable: true, value: { replaceState(_: unknown, __: string, path: string) { location.href = new URL(path, location).href; } } },
	});
	try {
		await act(async () => reactRoot.render(<AppRouterContext.Provider value={router}>
			<InteractionLayersProvider><ServerEventsProvider connect={() => ({ close() {}, onOpen() {}, onEvent() {} })}>
				<CourseSelectorScreen />
			</ServerEventsProvider></InteractionLayersProvider>
		</AppRouterContext.Provider>));
		await until("the linked version", () => !!host.querySelector('select[aria-label="Syllabus version"]'));
		assert.match(host.textContent!, /1MA013/);
		assert.equal(host.querySelector<HTMLSelectElement>('select[aria-label="Syllabus version"]')!.value, "2022-HT");
		assert.equal(location.href, "https://example.org/courses");
		await click(button(/^← Back$/));
		await until("selector home", () => !!host.querySelector('input[type="search"]'));
	} finally {
		await act(async () => reactRoot.unmount());
		host.remove();
		for (const [key, descriptor] of saved) {
			if (descriptor) Object.defineProperty(window, key, descriptor);
			else Reflect.deleteProperty(window, key);
		}
	}
});

it("adopts a course search typed into the server HTML before hydration", async () => {
	const { renderToString } = await import("react-dom/server");
	const { hydrateRoot } = await import("react-dom/client");
	const router = { bfcacheId: "fixture", back() {}, forward() {}, refresh() {}, hmrRefresh() {}, push() {}, replace() {}, async prefetch() {} };
	const view = <AppRouterContext.Provider value={router}>
		<InteractionLayersProvider><ServerEventsProvider connect={() => ({ close() {}, onOpen() {}, onEvent() {} })}>
			<CourseSelectorScreen />
		</ServerEventsProvider></InteractionLayersProvider>
	</AppRouterContext.Provider>;
	const host = document.createElement("div");
	document.body.append(host);
	host.innerHTML = renderToString(view);
	const search = host.querySelector<HTMLInputElement>('input[type="search"]')!;
	search.value = "envariabel";
	let root!: ReturnType<typeof hydrateRoot>;
	await act(async () => { root = hydrateRoot(host, view); });
	try {
		await until("the pre-hydration search result", () => /1MA013 · /.test(host.textContent!));
		assert.equal(host.querySelector('input[type="search"]'), search);
		assert.equal(search.value, "envariabel");
	} finally {
		await act(async () => root.unmount());
		host.remove();
	}
});
