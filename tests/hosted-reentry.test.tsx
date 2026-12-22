import React from "react";
import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { ChatListItem, LhMessage } from "../src/core/index.ts";
import { DeskSessions } from "../components/hosted/desk-session.ts";
import { DeskReturn, UnlockedSession } from "../components/hosted/desk-return.tsx";
import { CourseCode, openingQuestion, StepBar, WhereWeWere, returnDue, whereWeWere } from "../components/hosted/where-we-were.tsx";
import { QuestionDock, QuestionDockBar } from "../components/question-dock.tsx";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";

Object.assign(globalThis, { React });
process.env.LH_HOSTED = "1";
const tree = { version: 1, nodes: ["Intro", "Limits", "Continuity"].map(title => ({ id: title, title })), edges: [] };
const session: ChatListItem = { id: "c", title: "Calculus", course: { code: "1MA013", title: "Calculus" },
	updatedAt: "2025-01-01T10:00Z", createdAt: "2025-01-01T09:00Z", messageCount: 3, kind: "teach",
	phase: "teach", pendingQuestion: true, pendingProblem: false, compacting: false, busy: false };
const input = { question: "What's the limit?", options: [{ label: "Zero", value: "zero" }, { label: "One", value: "one" }], correctAnswer: "one", explanation: "Constant" };
const pose = (id: string, nodeId: string) => ({ id, role: "assistant", content: [{ type: "toolCall", name: "quiz", id: "same", arguments: { ...input, nodeId } }] });
const messages = [pose("a", "Intro"), { role: "toolResult", id: "r", toolName: "quiz", toolCallId: "same", isError: false,
	details: { correct: true, confidence: 70, questionText: input.question } }, pose("b", "Limits")] as LhMessage[];

test("return steps join graded checks to the exact pose and keep revisits current", () => {
	const recap = whereWeWere(session, tree, messages)!;
	assert.equal(recap.current, "Limits");
	assert.deepEqual(recap.done, [{ id: "Intro", title: "Intro", checks: { total: 1, right: 1, confidence: [70] } }]);
	assert.deepEqual(recap.next, ["Continuity"]);
	assert.equal(whereWeWere(session, tree, []), null);
	assert.equal(whereWeWere(session, null, messages), null);
	const header = renderToStaticMarkup(<DeskSessions.Provider value={[session]}><CourseCode id="c" /><StepBar tree={tree} messages={messages} /></DeskSessions.Provider>);
	assert.match(header, /1MA013.*data-step="done".*data-step="current".*Step 2 of 3.*Limits/);
});

test("only the original open question gets a return block, through the first new turn", () => {
	assert.equal(openingQuestion(messages, messages, "a", false), true);
	assert.equal(openingQuestion(messages, messages, null, false), false);
	assert.equal(openingQuestion(messages, messages, "a", true), false);
	assert.equal(openingQuestion(messages, [...messages, messages[0]!], "b", false), false);
	assert.equal(openingQuestion(messages, [...messages.slice(0, -1), messages[0]!], "b", false), false);
});

test("a break must exceed an hour, unless the desk followed an unlock", () => {
	const at = Date.parse(session.updatedAt);
	assert.equal(returnDue(session.updatedAt, at + 3600000, false), false);
	assert.equal(returnDue(session.updatedAt, at + 3600001, false), true);
	const view = (updatedAt: string, unlocked: string | null) => renderToStaticMarkup(
		<DeskSessions.Provider value={[{ ...session, updatedAt }]}><UnlockedSession.Provider value={unlocked}>
			<WhereWeWere id="c" tree={tree} messages={messages} />
		</UnlockedSession.Provider></DeskSessions.Provider>);
	assert.match(view(session.updatedAt, null), /Where we were.*1 of 1 check right.*70% sure.*Limits.*Continuity.*Answer the open question/);
	assert.equal(view(new Date().toISOString(), "other"), "");
	assert.match(view(new Date().toISOString(), "c"), /Where we were/);
});

test("the unlock handoff applies only to the first session from the desk", async () => {
	const view = (path: string) => <DeskReturn path={path}><UnlockedSession.Consumer>{id => <p>{id}</p>}</UnlockedSession.Consumer></DeskReturn>;
	const fixture = await mountPluginChrome({ activate() {} }, view("/"), {
		prepareDom({ document }) { const boot = document.createElement("div"); boot.id = "uuais-boot"; boot.className = "is-open"; document.body.append(boot); },
	});
	try {
		await fixture.render(view("/chat/c"));
		assert.equal(fixture.document.querySelector("p")!.textContent, "c");
		await fixture.render(view("/"));
		await fixture.render(view("/chat/c"));
		assert.equal(fixture.document.querySelector("p")!.textContent, "");
	} finally { await fixture.close(); }
});

test("the prompt leads, only recall and prediction get chips, and selecting expands optional thinking", async () => {
	const view = (predict: boolean) => <QuestionDock toolName="quiz" toolCallId="q" input={{ ...input, type: predict ? "predict" : "check" }}
		expanded onExpand={() => {}} onSubmit={() => {}} dictationClaim={false} />;
	const fixture = await mountPluginChrome({ activate() {} }, view(false));
	try {
		const doc = fixture.document;
		assert.equal(doc.querySelector("[data-question-part]")!.firstElementChild?.getAttribute("role"), "heading");
		assert.equal(doc.querySelector(".study-kind"), null);
		assert.ok(doc.querySelector("[data-compact-thinking]"));
		await fixture.click(doc.querySelector('[role="radio"]')!);
		assert.equal(doc.querySelector("[data-compact-thinking]"), null);
		await fixture.render(view(true));
		assert.equal(doc.querySelector(".study-kind")?.textContent, "Prediction");
	} finally { await fixture.close(); }
	const bar = (toolLabel: string) => renderToStaticMarkup(<QuestionDockBar question="Why?" toolName="explain" toolLabel={toolLabel} onExpand={() => {}} />);
	assert.doesNotMatch(bar("Probe"), /Probe/);
	assert.match(bar("Recall"), /Why\?.*Recall/);
});

test("unlock finish uses the desk pick when available and respects a locked lesson destination", async () => {
	const now = new Date().toISOString();
	const sessions = [{ ...session, updatedAt: now, title: "Limits" }, { ...session, id: "b", updatedAt: now, title: "Other", pendingQuestion: false }];
	const view = (path: string, ready: boolean) => <DeskSessions.Provider value={ready ? sessions : null}>
		<DeskReturn path={path}>{null}</DeskReturn>
	</DeskSessions.Provider>;
	const fixture = await mountPluginChrome({ activate() {} }, view("/", false), {
		prepareDom({ document }) {
			const boot = document.createElement("div");
			boot.id = "uuais-boot";
			boot.className = "is-open";
			boot.innerHTML = '<p class="uuais-boot-status">Notebook opened</p>';
			document.body.append(boot);
		},
	});
	try {
		const status = fixture.document.querySelector(".uuais-boot-status")!;
		assert.equal(status.textContent, "Notebook opened");
		await fixture.render(view("/", true));
		assert.equal(status.textContent, "Back to (Limits).");
		assert.equal(status.querySelector("strong")?.textContent, "(Limits)");
		await fixture.render(view("/chat/b", true));
		assert.equal(status.textContent, "Back to (Other).");
	} finally { await fixture.close(); }
});

for (const reduced of [false, true]) test("step changes fill the previous point and " + (reduced ? "cross-fade" : "draw towards the next"), async () => {
	const fixture = await mountPluginChrome({ activate() {} }, <StepBar tree={tree} messages={messages.slice(0, 1)} />, {
		prepareDom({ window }) {
			Object.defineProperty(window, "matchMedia", { configurable: true, value: () => ({ matches: reduced }) });
		},
	});
	try {
		const bar = fixture.document.querySelector(".study-steps")!;
		assert.equal(bar.querySelector(".step-arrived"), null);
		await fixture.render(<StepBar tree={tree} messages={messages} />);
		assert.ok(bar.classList.contains(reduced ? "step-fade" : "step-advance"));
		assert.ok(bar.querySelector('.step-finished[data-step="done"]'));
		assert.ok(bar.querySelector('.step-arrived[data-step="current"]'));
		assert.equal(!!bar.querySelector(".step-trail"), !reduced);
	} finally { await fixture.close(); }
});

test("hosted options expand in the original shuffled order and keep the non-answer row", async () => {
	const { optionOverflow } = await import("../components/hosted/question-kind.tsx");
	assert.equal(optionOverflow(4, false, new Set()), 0);
	assert.equal(optionOverflow(6, false, new Set()), 2);
	assert.equal(optionOverflow(6, true, new Set()), 0);
	assert.equal(optionOverflow(6, false, new Set([5])), 0);
	const options = [...input.options, ...["two", "three", "four", "five"].map(value => ({ value, label: value }))];
	const fixture = await mountPluginChrome({ activate() {} }, <QuestionDock toolName="quiz" toolCallId="overflow"
		input={{ ...input, options }} expanded onExpand={() => {}} onSubmit={() => {}} dictationClaim={false} />, {
		prepareDom({ window }) { window.HTMLElement.prototype.scrollIntoView = () => {}; },
	});
	try {
		const doc = fixture.document;
		const labels = () => [...doc.querySelectorAll('[role="radio"]')].map(el => el.textContent);
		const first = labels();
		assert.equal(first.length, 4);
		const more = doc.querySelector<HTMLElement>("[data-show-options]")!;
		assert.equal(more.textContent, "Show 2 more");
		await fixture.click(more);
		assert.deepEqual(labels().slice(0, 4), first);
		assert.equal(labels().length, 6);
		assert.match(doc.querySelector("[data-question-options]")!.textContent!, /I don't know/);
		assert.equal(doc.querySelector("[data-show-options]"), null);
	} finally { await fixture.close(); }
});

test("Start here follows syllabus order through needs-work marks and stops at completion", async () => {
	const { nextOpenOutcome } = await import("../components/hosted/outcome-menu.tsx");
	const outcomes = ["LO1", "LO2"].map(id => ({ id, text: id }));
	const shown = { status: "demonstrated" };
	assert.equal(nextOpenOutcome(outcomes, {}), outcomes[0]);
	assert.equal(nextOpenOutcome(outcomes, { LO1: shown, LO2: { status: "needs_work" } }), outcomes[1]);
	assert.equal(nextOpenOutcome(outcomes, { LO1: shown, LO2: shown }), undefined);
});
