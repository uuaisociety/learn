"use client";

import { useEffect, useRef, useState } from "react";
import type { LhMessage } from "@/src/core";
import { hostedError } from "@/lib/hosted-errors";
import { MessageResponse } from "../ai-elements/message";
import { TranscriptWorkingLabel } from "../transcript-entry";
import { useSideThread } from "../use-side-thread";

const prompt = "Quick recap: summarise where we were in this lesson in at most three sentences and end with one sentence naming what the open question asks, without listing its answer options and without answering it.";

/** A separate view of the same durable side conversation. Never open the
 * companion, consume its selection or send the student's unfinished work. */
export function useQuickRecap(id: string, messages: LhMessage[]) {
	const { open, ask, close, state, currentSegmentId } = useSideThread(id, messages);
	const [visible, setVisible] = useState(false);
	const [result, setResult] = useState<{ text: string; error?: string }>();
	const trigger = useRef<HTMLButtonElement>(null);

	function start() {
		const thread = open({ anchor: { kind: "composer" } });
		if (!thread || thread.answering) return;
		setVisible(true);
		setResult(undefined);
		void ask(prompt, false, thread.threadId);
	}

	// Freeze this reply before a later ordinary side question changes the tail.
	useEffect(() => {
		if (!state || state.answering) return;
		const last = state.messages.at(-1);
		const answer = last?.role === "assistant" && !state.error ? last : undefined;
		setResult({ text: answer?.text ?? "", error: state.error ?? answer?.error });
		close(state.threadId);
	}, [state, close]);

	const text = state?.streamText || result?.text;
	return {
		button: <button type="button" ref={trigger} className="study-recap-button" disabled={!currentSegmentId || state?.answering}
			onClick={start}>Quick recap</button>,
		answer: visible && <section aria-label="Quick recap" className="study-recap">
			<div className="flex items-center justify-between gap-2 font-ui text-sm text-muted-foreground">
				{state?.answering ? <TranscriptWorkingLabel label="Thinking" text="Thinking…" /> : <span>Quick recap</span>}
				<button type="button" className="ml-auto min-h-11 px-2 hover:text-foreground" aria-label="Dismiss quick recap"
					onClick={() => { setVisible(false); if (!state?.answering) trigger.current?.focus(); }}>Dismiss</button>
			</div>
			<div aria-live="polite" aria-busy={!!state?.answering}>
				{text && <MessageResponse streaming={state?.answering}>{text}</MessageResponse>}
				{result?.error && <p role="alert">{hostedError(result.error).message}</p>}
			</div>
		</section>,
	};
}
