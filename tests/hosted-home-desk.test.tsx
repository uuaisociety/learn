import React from "react";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChatListItem } from "../src/core/index.ts";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";
import { resumeSession } from "../components/hosted/desk-session.ts";
import { HomeDesk } from "../components/hosted/home-desk.tsx";

Object.assign(globalThis, { React });
const now = Date.parse("2026-12-22T12:00Z");
const session: ChatListItem = {
	id: "sample", title: "Limits and continuity", kind: "teach", updatedAt: new Date(now - 3600000).toISOString(),
	createdAt: new Date(now - 7200000).toISOString(), messageCount: 6, phase: "teach", busy: false, compacting: false,
	pendingQuestion: true, pendingProblem: false, lastQuestion: "What happens at zero?",
	plan: { count: 3, currentIndex: 1, current: "Limits", next: "Continuity" }, checks: { right: 2, total: 3 },
	course: { code: "1MA013", title: "Calculus" },
};

test("resume prefers waiting input, then recent activity, excluding concluded and earlier sessions", () => {
	const recent = { ...session, updatedAt: new Date(now).toISOString(), pendingQuestion: false };
	const older = { ...session, updatedAt: new Date(now - 15 * 86400000).toISOString() };
	const problem = { ...recent, pendingProblem: true };
	assert.equal(resumeSession([recent, session], now), session);
	assert.equal(resumeSession([session, problem], now), problem);
	assert.equal(resumeSession([older, recent, { ...session, concluded: true }], now), recent);
	assert.equal(resumeSession([older, { ...recent, updatedAt: "invalid" }], now), undefined);
	assert.equal(resumeSession([], now), undefined);
});

test("desk shows the waiting lesson, recall and non-contiguous outcomes, then the empty start surface", async () => {
	const progress = {
		enrolments: [{ ref: "se/uu/1MA013", title: "Calculus", addedAt: "", term: "2026-HT",
			totals: { outcomes: 3, demonstrated: 2, nextOpen: { id: "LO2", text: "Derivatives" }, ids: ["LO1", "LO2", "LO3"] } }],
		outcomes: { "se/uu/1MA013@2026-HT": { LO1: { status: "demonstrated" }, LO3: { status: "demonstrated" } } },
	};
	const view = (lesson?: ChatListItem) => <HomeDesk session={lesson} loading={false} progress={progress as never}
		picking={false} selection={new Set()} onClose={() => {}} onSelect={() => {}} />;
	const fixture = await mountPluginChrome({ activate() {} }, view(session), {
		pathname: "/",
		prepareDom({ window }) {
			Object.defineProperty(window, "matchMedia", { configurable: true, value: () => ({ matches: true }) });
		},
		fetch: async () => Response.json({
			propositions: [{ id: "p", name: "One plus one?", statement: "Two", createdAt: "2025" },
				...Array.from({ length: 60 }, (_, i) => ({ id: String(i), name: "", statement: "", createdAt: "2026" }))],
			chains: [], nodeSessions: {}, logicalEdges: [],
		}),
	});
	try {
		const doc = fixture.document;
		assert.equal(doc.querySelector("h1")!.textContent, "Back to (Limits).");
		assert.match(doc.querySelector(".desk-resume")!.textContent!, /Teaching · step 2 of 3.*2 of 3 checks right.*What happens at zero/);
		assert.equal(doc.querySelector(".desk-wait a")?.getAttribute("href"), "/chat/sample");
		assert.equal(doc.querySelector(".desk-route [aria-current]")?.textContent, "Limits");
		assert.match(doc.querySelector(".desk-outcomes")!.textContent!, /2 of 3.*LO2, Derivatives/);
		assert.equal(doc.querySelectorAll(".desk-outcomes [data-done]").length, 2);
		assert.equal(doc.querySelectorAll(".desk-map circle").length, 40);
		assert.ok(doc.querySelector(".desk-recall [inert]"));
		await fixture.click(doc.querySelector(".desk-recall button")!);
		assert.equal(doc.querySelector(".desk-recall [data-open]")?.textContent, "Two");
		assert.equal(doc.activeElement?.textContent, "Didn’t know");
		await fixture.click(doc.querySelector(".desk-recall button")!);
		assert.equal(doc.querySelector(".desk-recall"), null);
		await fixture.render(view());
		assert.equal(doc.querySelector(".desk-resume"), null);
		assert.match(doc.querySelector(".desk-start")!.textContent!, /Your tutor checks what you know/);
	} finally { await fixture.close(); }
});

test("desk growth picks one real line per new idea once, at most three, scoped to the student", async () => {
	const { deskVisit, newConnections } = await import("../components/hosted/desk-growth.ts");
	const graph = {
		propositions: Array.from({ length: 6 }, (_, i) => ({ id: String(i), createdAt: new Date(now + i).toISOString() })),
		logicalEdges: [1, 2, 3, 4, 5].map(i => ({ from: "0", to: String(i) })),
	};
	assert.deepEqual(newConnections(graph, 0, now + 5), []);
	assert.deepEqual(newConnections(graph, now, now + 5).map(e => e.to), ["5", "4", "3"]);
	assert.deepEqual(newConnections(graph, now + 3, now + 4), [{ from: "0", to: "4" }]);
	assert.deepEqual(newConnections({ ...graph, logicalEdges: [] }, now, now + 5), []);
	const values = new Map<string, string>();
	const fixture = await mountPluginChrome({ activate() {} }, null);
	try {
		Object.assign(globalThis, { localStorage: { getItem: values.get.bind(values), setItem: values.set.bind(values) } });
		fixture.document.body.dataset.draftScope = "one";
		assert.deepEqual(deskVisit(graph, now), []);
		fixture.document.body.dataset.draftScope = "two";
		assert.deepEqual(deskVisit(graph, now + 5), []);
		fixture.document.body.dataset.draftScope = "one";
		assert.equal(deskVisit(graph, now + 5).length, 3);
		assert.deepEqual(deskVisit(graph, now + 6), []);
		assert.deepEqual([...values.values()], [String(now + 6), String(now + 5)]);
	} finally { Reflect.deleteProperty(globalThis, "localStorage"); await fixture.close(); }
});

test("the waiting question typesets both a piecewise function and its limit", async () => {
	const lastQuestion = String.raw`Let $f(x)=\begin{cases}x+1,& x<0\\ x^2,& x\ge 0\end{cases}$. What is $\lim_{x\to 0}f(x)$?`;
	const view = (question: string) => <HomeDesk session={{ ...session, lastQuestion: question }} loading={false}
		picking={false} selection={new Set()} onClose={() => {}} onSelect={() => {}} />;
	const fixture = await mountPluginChrome({ activate() {} }, view(lastQuestion), {
		pathname: "/",
		fetch: async () => Response.json({ propositions: [], logicalEdges: [] }),
	});
	try {
		const wait = fixture.document.querySelector(".desk-wait")!;
		assert.equal(wait.querySelectorAll(".katex").length, 2);
		assert.ok(wait.querySelector(".katex .mtable"));
		assert.doesNotMatch(wait.textContent!, /\$|\\begin|\\lim/);
		await fixture.render(view(String.raw`Find \(x\) in \begin{matrix}1 & x\end{matrix}`));
		assert.equal(wait.querySelectorAll(".katex").length, 2);
		assert.equal(wait.querySelector(".katex-error"), null);
	} finally { await fixture.close(); }
});
