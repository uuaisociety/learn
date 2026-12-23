import React from "react";
import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { CourseBody } from "../components/course-selector.tsx";
import { HomeDesk } from "../components/hosted/home-desk.tsx";
import type { CourseView, CoursesState } from "../lib/hosted-courses.ts";
import type { ChatListItem } from "../src/core/index.ts";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";

Object.assign(globalThis, { React });
const ref = "se/uu/1MA013";
const term = "2025-HT";
const title = "Single Variable Calculus";
const code = "1MA013";
const at = "2026-12-22T12:00:00Z";
const ids = Array.from({ length: 11 }, (_, i) => "LO" + (i + 1));
const nextOpen = { id: "LO5", text: "Use the chain rule to differentiate composite functions." };
const view: CourseView = {
	ref, term, terms: [term], plans: [], fallback: [], untranslated: false, ownerName: { en: "Uppsala University" },
	record: { kind: "course", code, institution: "uu", title: { en: title }, credits: { value: 10 } },
	syllabus: { course: code, institution: "uu", lang: "en", source: { url: "https://www.uu.se/", sha256: "" },
		extraction: { pipeline: "", status: "ok", fields: {} }, learning_outcomes: ids.map(id => ({ id, text: id === nextOpen.id ? nextOpen.text : id })) },
};
const progress: CoursesState["progress"] = {
	enrolments: [{ ref, title, addedAt: at, term, totals: { outcomes: ids.length, demonstrated: 4, nextOpen, ids } }],
	outcomes: { [ref + "@" + term]: Object.fromEntries(ids.slice(0, 4).map(id => [id, { status: "demonstrated", by: "learner", at }])) },
	budgets: { [ref]: { hours: [10, 20], goal: "Pass the exam", estimate: 15, setAt: at } },
};
const session: ChatListItem = {
	id: "sample", title: "Differentiation", kind: "teach", updatedAt: at, createdAt: at, messageCount: 6, phase: "teach",
	busy: false, compacting: false, pendingQuestion: false, pendingProblem: false, course: { code, title },
};
const course = (data = progress, update = async (_operation: string, _input?: unknown) => true) =>
	<CourseBody view={view} shell={{ state: { progress: data, lang: "en", owners: [], source: null, error: null, loading: false },
		update, go() {}, startLearning() {} }} />;
const desk = (data = progress) => <HomeDesk session={session} loading={false} progress={data}
	picking={false} selection={new Set()} onClose={() => {}} onSelect={() => {}} />;

test("SSR puts planned time under the course title and beside the desk progress only when budgeted", () => {
	const doc = parseHTML(renderToStaticMarkup(course())).document;
	assert.match(doc.querySelector("h1 + details > summary")!.textContent!, /Planned: 10–20 h · 4 of 11 outcomesChange/);
	const group = doc.querySelector('[role="group"][aria-label="Planned time"]')!;
	assert.deepEqual(Array.from(group.querySelectorAll("button"), b => b.textContent), ["5–10 h", "10–20 h", "20–40 h", "40 h+", "Clear"]);
	assert.equal(group.querySelector('[aria-pressed="true"]')?.textContent, "10–20 h");
	assert.match(renderToStaticMarkup(desk()), /4 of 11 · Planned 10–20 h/);
	const cleared = { ...progress, budgets: {} };
	assert.doesNotMatch(renderToStaticMarkup(course(cleared)) + renderToStaticMarkup(desk(cleared)), /Planned/);
});

test("inline range and Clear send only the course reference and selected bounds", async () => {
	const calls: unknown[] = [];
	const fixture = await mountPluginChrome({ activate() {} }, course(progress, async (op, body) => { calls.push([op, body]); return true; }));
	try {
		const details = fixture.document.querySelector("details")!;
		const buttons = details.querySelectorAll("button");
		for (const index of [0, 4]) {
			details.open = true;
			await fixture.click(buttons[index]!);
			assert.equal(details.open, false);
		}
		assert.deepEqual(calls, [["budget", { ref, hours: [5, 10] }], ["budget", { ref, hours: null }]]);
	} finally { await fixture.close(); }
});
