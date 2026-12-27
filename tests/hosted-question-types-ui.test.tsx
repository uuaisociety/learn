/** The written question cards: answering, asking for another type, debates and the saved record. */
import React, { act } from "react";
Object.assign(globalThis, { React });
import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
process.env.LH_HOSTED = "1"; // before any component is loaded
const { mountPluginChrome } = await import("./helpers/plugin-chrome.tsx");
const { QuestionDock } = await import("../components/question-dock.tsx");
const { AnsweredCard } = await import("../components/answered-card.tsx");
const { buildAnswer, askAsAnswer } = await import("../src/core/index.ts");
type Answer = import("../src/core/index.ts").QuestionAnswerData;
type PosedQuestion = import("../src/core/index.ts").PosedQuestion;

const base = { type: "check", nodeId: "n", details: "", correctAnswer: "THE KEY" };
const gaps = { ...base, format: "fill_blanks", reason: "Exact terms first.", question: "A [[1]] and [[2]].", blanks: [{ accept: ["one"] }, { accept: ["two"], hint: "a word" }] };
const steps = { ...base, format: "find_mistake", question: "Which line?", steps: ["First", "Second"], mistakeStep: 2 };
const claim = { ...base, format: "debate", question: "The claim" };

async function card(input: object, run: (page: { document: Document; sent: Answer[]; press: (text: string) => Promise<void>; click: (element: Element) => Promise<void>; type: (box: Element, text: string) => Promise<void> }) => Promise<void>, debate?: PosedQuestion[], toolName = "explain") {
	const sent: Answer[] = [];
	const observer = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
	Object.assign(globalThis, { ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } });
	const fixture = await mountPluginChrome({ activate() {} }, <QuestionDock toolCallId="q" toolName={toolName as never} input={input as never} debate={debate} expanded onExpand={() => {}}
		onSubmit={(answer: Answer) => { sent.push(answer); }} />);
	const document = fixture.document as unknown as Document;
	try {
		await run({ document, sent, click: element => fixture.click(element as HTMLElement),
			press: text => { const button = [...document.querySelectorAll("button")].find(b => b.textContent!.trim() === text); assert.ok(button, text); return fixture.click(button); },
			type: (box, text) => act(async () => {
				const props = Object.entries(box).find(([key]) => key.startsWith("__reactProps"))![1] as { onChange: (event: object) => void };
				props.onChange({ target: { value: text } });
			}) });
	} finally { await fixture.close(); if (observer) Object.defineProperty(globalThis, "ResizeObserver", observer); else Reflect.deleteProperty(globalThis, "ResizeObserver"); }
}
const submit = (document: Document) => act(async () => { document.querySelector("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })); });

test("gaps are filled in inside the sentence and marked on submit", () => card(gaps, async ({ document, sent, type }) => {
	assert.match(document.body.textContent!, /Exact terms first\./);
	const inputs = [...document.querySelectorAll("input.study-gap")];
	assert.deepEqual(inputs.map(input => input.getAttribute("aria-label")), ["Blank 1 of 2", "Blank 2 of 2"]);
	assert.doesNotMatch(document.body.innerHTML, /THE KEY|\[\[/);
	await type(inputs[1]!, "Two");
	assert.equal(document.querySelectorAll("input.study-gap")[1], inputs[1], "typing keeps the same box, and so the focus");
	await submit(document);
	assert.deepEqual(sent[0]!.gaps, [{ given: "", correct: false }, { given: "Two", correct: true }]);
}));

test("a worked solution needs a line or \"No mistake\"", async () => {
	await card(steps, async ({ document, sent, press }) => {
		await submit(document);
		assert.equal(sent.length, 0);
		await press("No mistake");
		assert.deepEqual([sent[0]!.step, sent[0]!.correct], [0, false]);
	});
	await card(steps, async ({ document, click }) => {
		await click(document.querySelectorAll(".study-steps-list button")[1]!);
		assert.equal(document.querySelectorAll('.study-steps-list [aria-checked="true"]').length, 1);
		assert.match(document.body.textContent!, /What is wrong on line 2\?/);
	});
});

test("another type can be asked for, but not a debate before teaching", async () => {
	await card(gaps, async ({ sent, press }) => {
		await press("Ask another way");
		await press("Debate");
		assert.deepEqual([sent[0]!.askAs, sent[0]!.dismissed, sent[0]!.tool], ["debate", true, "explain"]);
	});
	await card({ question: "Q", details: "", options: [{ label: "A", value: "a" }, { label: "B", value: "b" }], correctAnswer: "a", explanation: "E" }, async ({ document, press }) => {
		await press("Ask another way");
		const offered = [...document.querySelectorAll('.study-actions [role="group"] button')].map(b => b.textContent);
		assert.deepEqual(offered, ["Free text", "In my own words", "Fill in the blanks", "Find the mistake", "Coding"]);
	}, undefined, "probe");
});

const said = (text: string, round: number, ended = false) => buildAnswer({ kind: "explain", question: "x", mode: "text", options: [], committedAnswer: "THE KEY", format: "debate", debateRound: round, createdAt: "" } as never, { text, endedDebate: ended }, "explain");

test("a debate shows its claim and the exchange, and can be ended", async () => {
	const rounds: PosedQuestion[] = [{ tool: "explain", input: claim, answer: said("My view", 1) }, { tool: "explain", input: { ...claim, question: "But what about zero?" } }];
	await card(rounds[1]!.input as object, async ({ document, sent, press }) => {
		assert.match(document.body.textContent!, /The claim.*My view.*But what about zero\?.*Round 2 of at most 4/s);
		assert.doesNotMatch(document.body.textContent!, /Ask another way/);
		await press("End the debate");
		assert.deepEqual([sent[0]!.endedDebate, sent[0]!.debateRound, sent[0]!.dontKnow], [true, 2, false]);
	}, rounds);
});

const show = (input: object, answer: Answer, debate?: { rounds: PosedQuestion[]; closed: boolean }) =>
	renderToStaticMarkup(<AnsweredCard answer={answer} input={input} toolName="explain" debate={debate} />);

test("the record shows the marks, and hides the answer while a debate is open", () => {
	const answer = buildAnswer({ kind: "explain", question: gaps.question, mode: "text", options: [], committedAnswer: "THE KEY", format: "fill_blanks", gaps: gaps.blanks, createdAt: "" } as never, { gaps: ["one", "three"] }, "explain");
	const markup = show(gaps, answer);
	assert.match(markup, /1 of 2 right/);
	assert.deepEqual([...markup.matchAll(/data-correct="(\w+)"/g)].map(m => m[1]), ["true", "false"]);
	const unknown = show(gaps, buildAnswer({ kind: "explain", question: gaps.question, mode: "text", options: [], committedAnswer: "THE KEY", format: "fill_blanks", gaps: gaps.blanks, createdAt: "" } as never, { dontKnow: true }, "explain"));
	assert.match(unknown, /A ____ and ____/);
	const rounds: PosedQuestion[] = [{ tool: "explain", input: claim, answer: said("My view", 1) }];
	assert.doesNotMatch(show(claim, said("My view", 1), { rounds, closed: false }), /THE KEY|>Answer</);
	assert.match(show(claim, said("My view", 1), { rounds, closed: true }), />Answer</);
	const asked = show(gaps, { ...askAsAnswer("explain", gaps.question, "code"), committed: "THE KEY" });
	assert.match(asked, /another way: Coding/);
	assert.doesNotMatch(asked, /THE KEY/);
});
