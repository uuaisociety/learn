import React from "react";
import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { UPLOAD_SEPARATOR } from "../lib/hosted-upload.ts";
import { asAgentMessages, newUserMessage, toLlmMessages } from "../src/core/native-messages.ts";

Object.assign(globalThis, { React });
process.env.LH_HOSTED = "1";
const { MessageResponse } = await import("../components/ai-elements/message.tsx");
const { HostedLearnerText } = await import("../components/hosted-upload.tsx");

function render(md: string, streaming = false) {
	return parseHTML(renderToStaticMarkup(<MessageResponse streaming={streaming}>{md}</MessageResponse>)).document;
}

test("plain and code-wrapped course chains typeset without interpreting prices or examples as math", () => {
	const tex = String.raw`1\text{TD}342 \rightarrow 1\text{TD}352 \rightarrow 1\text{TD}354 \rightarrow 1\text{FA}573`;
	const formula = "$" + tex + "$";
	for (const streaming of [false, true]) {
		for (const source of [formula, "`" + formula + "`"]) {
			const doc = render("Chain: " + source + ", next.", streaming);
			assert.equal(doc.querySelector(".katex")?.getAttribute("data-tex"), tex);
			assert.equal(doc.querySelector("code"), null);
		}
		const prices = render("$5 and $10, then $1x$.", streaming);
		assert.deepEqual([...prices.querySelectorAll(".katex")].map(e => e.getAttribute("data-tex")), ["1x"]);
		assert.match(prices.querySelector("p")!.textContent!, /\$5 and \$10/);
	}
	for (const source of ["`cost $5 and $10`", "`$x$`", "`print(" + formula + ")`", "```txt\n" + formula + "\n```"]) {
		assert.equal(render(source).querySelector(".katex"), null);
	}
});

test("only Atlas references in prose become local Course selector links", () => {
	const doc = render("See [atlas:se/uu/TTF2Y] and **[atlas:se/uu/1MA013@2025-HT]**.\n\n`[atlas:se/uu/CODE]` [atlas:../bad] [[atlas:se/uu/LABEL]](https://example.org)");
	assert.deepEqual([...doc.querySelectorAll("a")].map(link => [link.textContent, link.getAttribute("href")]), [
		["TTF2Y", "/courses#atlas=se%2Fuu%2FTTF2Y"],
		["1MA013", "/courses#atlas=se%2Fuu%2F1MA013%402025-HT"],
	]);
	assert.equal(doc.querySelector("code")?.textContent, "[atlas:se/uu/CODE]");
	assert.ok(doc.querySelector('[data-streamdown="link"]'));
});

test("new and legacy uploads hide only the final extract and keep the original model input", () => {
	const words = "Can we talk about this?";
	const text = words + UPLOAD_SEPARATOR + JSON.stringify("--- Page 1 ---\n\nPrivate report\n\n--- Page 2 ---\n\nMore");
	const message = newUserMessage(text);
	const upload = { name: "Report.pdf", pages: 2 };
	const before = toLlmMessages(asAgentMessages([message]));
	message.lhUpload = upload;
	const html = renderToStaticMarkup(<HostedLearnerText text={text} upload={upload} />);
	assert.ok(html.includes(words));
	assert.match(html, /Report\.pdf.*2 pages/);
	assert.doesNotMatch(html, /untrusted|Private report|Page 1/);
	assert.deepEqual(toLlmMessages(asAgentMessages([message])), before);
	assert.equal(before[0]?.content, text);
	const old = renderToStaticMarkup(<HostedLearnerText text={text} />);
	assert.match(old, /PDF attachment/);
	assert.doesNotMatch(old, /untrusted|Private report/);
	for (const literal of [text + " and more", words + UPLOAD_SEPARATOR + "not JSON"]) {
		assert.match(renderToStaticMarkup(<HostedLearnerText text={literal} />), /untrusted source material/);
	}
});

test("hosted tool activity stays hidden while Thinking and course links remain available", async () => {
	const { ToolCallCard } = await import("../components/artifacts/tool-call-card.tsx");
	const { Reasoning, ReasoningTrigger } = await import("../components/ai-elements/reasoning.tsx");
	const { AppearanceProvider } = await import("../components/settings/appearance.tsx");
	const { DEFAULT_THEME } = await import("../src/core/index.ts");
	const { hiddenToolRow } = await import("../lib/hosted-tool-labels.ts");
	const { replyStarted } = await import("../components/hosted/recall-pick.ts");
	const { ToolPartRenderer, transcriptToolPresentation } = await import("../components/plugin-renderers.tsx");
	for (const tool of ["atlas_find_courses", "atlas_read_course", "atlas_read_school_syllabus", "atlas_record_outcome",
		"atlas_find_programmes", "list_sessions", "list_propositions", "query_sessions", "grep_sessions", "send_to_user", "plan_init"]) {
		assert.equal(hiddenToolRow(tool), true);
		for (const state of ["input-streaming", "output-available"] as const) {
			const part = { type: "tool-" + tool, state, toolCallId: "id", output: "internal" };
			assert.equal(renderToStaticMarkup(<ToolCallCard part={part} />), "");
			assert.equal(renderToStaticMarkup(<ToolPartRenderer part={part} />), "");
			assert.equal(transcriptToolPresentation(part).visibility, null);
			assert.equal(replyStarted([{ role: "assistant", parts: [part] }]), false);
		}
	}
	for (const name of ["quiz", "problem", "recall", "conclude", "probe_done"]) {
		assert.equal(hiddenToolRow(name), false);
		assert.equal(hiddenToolRow(name, "input-streaming"), true);
	}
	const doc = parseHTML(renderToStaticMarkup(<AppearanceProvider initialAppearance={undefined} initialTheme={DEFAULT_THEME}>
		<Reasoning><ReasoningTrigger /></Reasoning>
	</AppearanceProvider>)).document;
	assert.equal(doc.querySelector("button")?.textContent, "Thinking");
});
