import React from "react";
import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";

Object.assign(globalThis, { React });
delete process.env.LH_HOSTED;
delete process.env.LH_UUAIS_UI;
const { FeedbackProvider, ItemFeedback, useLessonCheck } = await import("../components/hosted/feedback-ui.tsx");

const Due = () => useLessonCheck(50) && "due";

test("desktop transcripts retain the disclosure and render no hosted feedback", () => {
	assert.equal(renderToStaticMarkup(<FeedbackProvider chatId="chat">
		<ItemFeedback target="message" item="m" />
		<ItemFeedback target="quiz" item="a"><button>Why</button></ItemFeedback>
		<Due />
	</FeedbackProvider>), "<button>Why</button>");
});
