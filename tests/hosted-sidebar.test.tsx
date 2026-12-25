import React, { act } from "react";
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
			pathname: "/",
			fetch: async url => String(url) === "/api/chats"
				? Response.json({ chats: [{ ...sample, updatedAt: new Date().toISOString() }] })
				: new Response(null, { status: 503 }),
		});
	try {
		const sidebar = fixture.document.querySelector("aside")!;
		assert.equal(sidebar.querySelector('[data-testid="study-map"]')?.textContent, "Map");
		assert.equal(fixture.document.querySelector(".study-phone-bar a")?.textContent, "Continue Limits");
		assert.ok(sidebar.hasAttribute("inert"));
		assert.doesNotMatch(sidebar.querySelector('[data-testid="session-search"]')!.className, /placeholder:text-muted-foreground\//);
		const label = [...sidebar.querySelectorAll("span")].find(el => el.textContent === "Sessions")!;
		assert.doesNotMatch(label.className, /text-muted-foreground\//);
		const toggle = [...fixture.document.querySelectorAll("button")].find(b => b.textContent === "closed")!;
		await fixture.click(toggle);
		assert.equal(sidebar.hasAttribute("inert"), false);
		assert.deepEqual([...sidebar.querySelectorAll(".study-nav button")].map(b => b.textContent), ["Teach me", "Practise", "", "My courses", "Map"]);
		const search = sidebar.querySelector<HTMLButtonElement>('.study-nav [aria-controls="study-search"]')!;
		assert.ok(sidebar.querySelector("#study-search")!.hasAttribute("hidden"));
		await fixture.click(search);
		assert.equal(search.getAttribute("aria-expanded"), "true");
		const input = sidebar.querySelector<HTMLInputElement>("#study-search input")!;
		const key = (target: HTMLElement, value: string) => act(async () => {
			target.dispatchEvent(Object.assign(new window.Event("keydown", { bubbles: true, cancelable: true }), { key: value }));
		});
		await key(input, "Tab");
		assert.equal(fixture.document.activeElement?.getAttribute("data-testid"), "kind-filter-teach");
		await key(fixture.document.activeElement as HTMLElement, "Tab");
		assert.equal(fixture.document.activeElement?.getAttribute("data-testid"), "kind-filter-practice");
		await fixture.click(fixture.document.activeElement as HTMLElement);
		assert.equal(sidebar.querySelector("[data-session-id]"), null);
		await fixture.click(toggle);
		assert.ok(sidebar.hasAttribute("inert"));
	} finally { await fixture.close(); }
});

// ── Hosted sidebar tools: the AI allowance meter and Feedback ────────────────

const { usageOf, usedShare, nextReset, feedbackPage, feedbackMailto, UsagePanel } = await import("../components/hosted/sidebar-tools.tsx");
const { SessionRow } = await import("../components/sidebar.tsx");
const { renderToStaticMarkup } = await import("react-dom/server");

test("the allowance meter reads the gateway's answer, including its own-key and locked states", () => {
	const week = usageOf(200, { source: "uuais", limitUsd: 2, usageUsd: 40, remainingUsd: 1.5, limitReset: "weekly" });
	// OpenRouter's usage is all-time spend: the week's spend is the limit less what remains.
	assert.deepEqual(week, { kind: "ok", source: "uuais", limitUsd: 2, usedUsd: 0.5, remainingUsd: 1.5, reset: "weekly" });
	assert.equal(usedShare(week), 0.25);
	assert.equal(usageOf(200, { source: "own", limitUsd: null, usageUsd: 3, remainingUsd: null, limitReset: null }).kind, "ok");
	assert.equal(usedShare(usageOf(200, { source: "own", limitUsd: null, usageUsd: 3, remainingUsd: null })), null);
	assert.deepEqual(usageOf(423, { error: "locked" }), { kind: "locked" });
	assert.deepEqual(usageOf(404, { error: "no_key" }), { kind: "no-key" });
	assert.deepEqual(usageOf(502, { error: "openrouter_unavailable" }), { kind: "unavailable" });

	// Resets: midnight UTC, weeks from Monday.
	const thursday = new Date("2026-12-24T15:00:00Z");
	assert.equal(nextReset("weekly", thursday)?.toISOString(), "2026-12-28T00:00:00.000Z");
	assert.equal(nextReset("weekly", new Date("2026-12-28T00:00:00Z"))?.toISOString(), "2027-01-04T00:00:00.000Z");
	assert.equal(nextReset("daily", thursday)?.toISOString(), "2026-12-25T00:00:00.000Z");
	assert.equal(nextReset("monthly", thursday)?.toISOString(), "2027-01-01T00:00:00.000Z");
	assert.equal(nextReset(null, thursday), null);

	const panel = (status: number, body: unknown) => renderToStaticMarkup(<UsagePanel usage={usageOf(status, body)} now={thursday} />).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
	(globalThis as { location?: unknown }).location ??= { pathname: "/chat/x" };
	assert.match(panel(200, { source: "uuais", limitUsd: 2, remainingUsd: 0.2, limitReset: "weekly" }), /90% used this week .*Resets Mon 28 Dec.* Running low\./);
	assert.doesNotMatch(panel(200, { source: "uuais", limitUsd: 2, remainingUsd: 0.2, limitReset: "weekly" }), /\$/);
	assert.match(panel(200, { source: "own", limitUsd: null, usageUsd: 3, remainingUsd: null, limitReset: null }), /No limit set Your key/);
	assert.match(panel(200, { source: "uuais", limitUsd: 2, remainingUsd: 0, limitReset: "weekly" }), /Used up until Mon 28 Dec/);
	assert.match(panel(200, { source: "own", limitUsd: 10, remainingUsd: 8, limitReset: "monthly" }), /20% used this month Your key.*Manage your key/);
	assert.match(panel(423, {}), /Unlock your account to see your allowance\. Unlock/);
	assert.match(panel(404, {}), /No AI key is active/);
	assert.match(panel(502, {}), /isn.t available right now/);
});

test("feedback is a mail to UUAIS IT with the page and version, without ids or the query", () => {
	assert.equal(feedbackPage("/chat/chat_abc123"), "/chat/:id");
	assert.equal(feedbackPage("/chat/new"), "/chat/new");
	assert.equal(feedbackPage("/courses"), "/courses");

	const href = feedbackMailto("/chat/chat_private", "1.2.3");
	const url = new URL(href);
	assert.equal(url.protocol, "mailto:");
	assert.equal(url.pathname, "it@uuais.com");
	assert.equal(url.searchParams.get("subject"), "UUAIS Learning System feedback");
	assert.equal(url.searchParams.get("body"), "\r\n\r\n--\r\nPage: /chat/:id\r\nVersion: 1.2.3");
	assert.doesNotMatch(href, /chat_private|\+/);
	assert.equal(new URL(feedbackMailto("/courses", "")).searchParams.get("body"), "\r\n\r\n--\r\nPage: /courses");
});

test("a hosted row in its last week says so in words and is marked for the orange plate", () => {
	const now = Date.now();
	const chat = {
		id: "c1", title: "Rayleigh scattering", createdAt: new Date(now).toISOString(), updatedAt: new Date(now).toISOString(), kind: "teach", messageCount: 3,
		phase: "teach", pendingQuestion: false, pendingProblem: false, busy: false, compacting: false,
		pinned: false, warnAt: new Date(now - 86_400_000).toISOString(), expiresAt: new Date(now + 4.5 * 86_400_000).toISOString(),
	};
	const html = renderToStaticMarkup(<SessionRow chat={chat as never} active={false} onOpen={() => {}} />);
	assert.match(html, /data-expiring=""/);
	assert.match(html, /Deletes in 5 days/);
	const kept = renderToStaticMarkup(<SessionRow chat={{ ...chat, pinned: true, warnAt: null, expiresAt: null } as never} active={false} onOpen={() => {}} />);
	assert.doesNotMatch(kept, /data-expiring|Deletes in/);
});

const { groupSessions, MaterialRow, rowMeta } = await import("../components/hosted/session-list.tsx");
const { PhoneBar } = await import("../components/hosted/phone-bar.tsx");
const { UsageMeter, worthShowing } = await import("../components/hosted/sidebar-tools.tsx");
const sample = {
	id: "active", title: "Calculus", updatedAt: "2026-12-08T12:00Z", createdAt: "2026-12-01T12:00Z",
	kind: "teach", phase: "teach", messageCount: 2, compacting: false, pendingProblem: false, busy: false, pendingQuestion: false,
	plan: { current: "Limits", currentIndex: 1, count: 4 }, course: { code: "1MA013", title: "Calculus" },
} as const;

test("hosted rows prioritise expiry, a waiting student, writing, step and phase", () => {
	const waiting = { ...sample, busy: true, pendingQuestion: true };
	assert.equal(rowMeta(waiting, 2, ""), "Deletes in 2 days");
	assert.equal(rowMeta(waiting, null, ""), "Your turn");
	assert.equal(rowMeta({ ...sample, pendingProblem: true }, null, ""), "Your turn");
	assert.equal(rowMeta({ ...sample, busy: true }, null, ""), "Tutor is writing");
	assert.equal(rowMeta(sample, null, ""), "Step 2 of 4");
	assert.equal(rowMeta({ ...sample, plan: undefined }, null, ""), "Teaching");
	const html = renderToStaticMarkup(<SessionRow chat={waiting} active onOpen={() => {}} />);
	assert.match(html, /1MA013.*Your turn/);
	assert.doesNotMatch(html, /Waiting for input|Tutor is writing/);
});

test("groups keep the 14-day boundary, preserve relative order and move concluded sessions", () => {
	const now = Date.parse("2026-12-22T12:00Z");
	const { tree, headings } = groupSessions([{ ...sample, id: "done", concluded: true }, sample,
		{ ...sample, id: "older", updatedAt: new Date(now - 14 * 86400000 - 1).toISOString() },
	].map(session => ({ type: "session", session, score: 0 })), now);
	assert.deepEqual(tree.map(n => n.type === "session" && n.session.id), ["active", "done", "older"]);
	assert.deepEqual([...headings.values()], [{ label: "In progress", count: 1 }, { label: "Earlier", count: 2 }]);
});

test("the desk bar continues the waiting topic and allowance shows the period's share", () => {
	const html = renderToStaticMarkup(<PhoneBar sessions={[{ ...sample, updatedAt: new Date().toISOString() }]} />);
	assert.match(html, /href="\/chat\/active".*Continue Limits.*Start something new/);
	assert.equal(renderToStaticMarkup(<PhoneBar sessions={[]} />), "");
	const shown = (remainingUsd: number | null, limitUsd: number | null = .25) => worthShowing(usageOf(200, { limitUsd, remainingUsd }));
	assert.deepEqual([shown(.25), shown(.125), shown(.12), shown(0), shown(null, null)], [false, false, true, true, false]);
	assert.equal(worthShowing(usageOf(502, {})), false);
	const meter = renderToStaticMarkup(<UsageMeter usage={usageOf(200, { limitUsd: .25, remainingUsd: .19 })} />);
	assert.match(meter, /AI allowance · 24%/);
	assert.doesNotMatch(meter, /\$/);
	assert.match(meter, /width:24%/);
});

test("a course's files are named by the course, with its code, the count and unread files", () => {
	const row = (files: number, unread?: number) => renderToStaticMarkup(<MaterialRow code="1TD184" shelf={{ title: "Optimisation", files, summary: "", unread }} open={() => {}} />).replace(/<[^>]+>/g, "|").replace(/\|+/g, "|");
	assert.equal(row(11), "|Optimisation|1TD184|11 files|");
	assert.equal(row(11, 2), "|Optimisation|1TD184|11 files|2 not fully read|");
	assert.equal(row(1, 1), "|Optimisation|1TD184|1 file|text not read|");
});

test("only accounts the gateway names see the model picker, and a refused change is undone", async () => {
	const { ModelPicker } = await import("../components/hosted/model-picker.tsx");
	const models = [{ key: "luna", name: "GPT-6 Luna", effort: "high" }, { key: "haiku", name: "Claude Haiku 5.5", effort: "high" }];
	const sent: unknown[] = [];
	let answer: object = {}, ok = true;
	const fetch = (async (_url: string, init?: RequestInit) => {
		if (init?.method !== "PUT") return Response.json(answer);
		sent.push(JSON.parse(String(init.body)));
		return Response.json({}, { status: ok ? 200 : 500 });
	}) as typeof globalThis.fetch;
	const mount = () => mountPluginChrome({ activate() {} }, <ModelPicker />, { fetch });
	let fixture = await mount();
	try {
		await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
		assert.equal(fixture.document.querySelector("select"), null);
		await fixture.close();
		answer = { model: null, models };
		fixture = await mount();
		await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
		const select = fixture.document.querySelector("select")!;
		assert.deepEqual([...select.options].map(option => option.textContent), ["Same as students", "GPT-6 Luna (high)", "Claude Haiku 5.5 (high)"]);
		const choose = (value: string) => act(async () => {
			Object.defineProperty(select, "value", { configurable: true, writable: true, value });
			select.dispatchEvent(new (fixture.document.defaultView as unknown as typeof globalThis).Event("change", { bubbles: true }));
			await new Promise(resolve => setTimeout(resolve, 20));
		});
		await choose("luna");
		assert.match(fixture.document.body.textContent!, /Used from the next reply/);
		ok = false;
		await choose("");
		assert.match(fixture.document.body.textContent!, /Couldn.t change the model/);
		assert.deepEqual(sent, [{ model: "luna" }, { model: null }]);
	} finally { await fixture.close(); }
});

test("the allowance distinguishes no use, a little use, nearly all and all of it, in both views", () => {
	for (const [amount, expected] of [[0, "0%"], [.0013, "&lt;1%"], [.0025, "1%"], [.2499, "99%"], [.25, "100%"]] as const) {
		const usage = usageOf(200, { limitUsd: .25, remainingUsd: .25 - amount });
		const meter = renderToStaticMarkup(<UsageMeter usage={usage} />);
		const panel = renderToStaticMarkup(<UsagePanel usage={usage} />).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
		assert.ok(meter.includes(`AI allowance · ${expected}`), meter);
		assert.ok(panel.includes(`${expected} used`), panel);
	}
});
