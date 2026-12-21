import React, { act } from "react";
import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";
import { RecallWhileYouWait } from "../components/hosted/recall-card.tsx";

Object.assign(globalThis, { React });

test("recall announces its cue and answer, then moves keyboard focus from Reveal to rating", async () => {
	const fixture = await mountPluginChrome({ activate() {} }, <RecallWhileYouWait chatId="lesson" waiting />, {
		fetch: async () => Response.json({
			propositions: [{ id: "p", name: "One plus one?", statement: "Two" }],
			chains: [], nodeSessions: { p: ["lesson"] },
		}),
	});
	try {
		const doc = fixture.document;
		await act(async () => { await delay(1300); });
		const live = doc.querySelector('[data-testid="uuais-recall-anchor"] [role="status"]')!;
		assert.match(live.textContent!, /One plus one/);
		assert.ok(doc.querySelector(".uuais-recall-answer[inert]"));
		const reveal = doc.querySelector<HTMLButtonElement>(".uuais-recall button")!;
		reveal.focus();
		await fixture.click(reveal);
		assert.equal(live.textContent, "Two");
		assert.equal(doc.activeElement?.textContent, "Again");
		assert.equal(doc.querySelector(".uuais-recall-answer[inert]"), null);
	} finally { await fixture.close(); }
});
