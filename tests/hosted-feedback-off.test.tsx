import React from "react";
import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";

Object.assign(globalThis, { React });
delete process.env.LH_HOSTED;
delete process.env.LH_UUAIS_UI;
const { FeedbackProvider, ItemFeedback, SessionFeedback } = await import("../components/hosted/feedback-ui.tsx");

test("desktop transcripts retain the disclosure and render no hosted feedback", () => {
	assert.equal(renderToStaticMarkup(<FeedbackProvider chatId="chat">
		<ItemFeedback target="message" item="m" />
		<ItemFeedback target="quiz" item="a"><button>Why</button></ItemFeedback>
		<SessionFeedback tutorTurns={8} questionOpen={false} busy={false} pauseId="pause" />
	</FeedbackProvider>), "<button>Why</button>");
});
