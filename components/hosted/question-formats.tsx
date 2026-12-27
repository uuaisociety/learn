"use client";

/** The parts of the question card that written questions add. See src/core/question-formats.ts. */
import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ToolContentResponse } from "@/components/ai-elements/message";
import { GlyphMark } from "@/components/ui/glyph-mark";
import {
	MAX_DEBATE_ROUNDS, QUESTION_STYLES, writtenFormat, type PosedQuestion, type QuestionAnswerData, type QuestionGap, type QuestionStyle,
	type WrittenFields, type WrittenFormat,
} from "@/src/core";
import { QuestionGaps } from "./question-gaps";

export interface Debate { rounds: PosedQuestion[]; closed: boolean }

export const answerLabel = (format: WrittenFormat, step?: number) => ({
	free_text: "Your answer", own_words: "Explain it in your own words", fill_blanks: "", debate: "Your reply", code: "Your code",
	find_mistake: step ? `What is wrong on line ${step}?` : "Pick the line with the mistake, then say what is wrong",
})[format];
const placeholders: Partial<Record<WrittenFormat, string>> = {
	own_words: "As you would explain it to a friend…", debate: "Defend your answer, or change it…", find_mistake: "What is wrong, and what should it say?",
};
export const answerPlaceholder = (format?: WrittenFormat) => (format && placeholders[format]) ?? "Type your answer…";
/** The disabled submit button says what is missing. */
export const missingLabel = (format: WrittenFormat, step?: number) =>
	format === "fill_blanks" ? "Fill in a gap" : format === "find_mistake" && step === undefined ? "Pick a line" : format === "code" ? "Write some code" : "Write an answer";

export function QuestionReason({ reason }: { reason?: string }) {
	return reason?.trim() ? <p className="study-reason">{reason.trim()}</p> : null;
}

export function GapInputs({ gaps, values, onChange, onSubmit, children }: {
	gaps: readonly QuestionGap[]; values: readonly string[]; onChange: (gap: number, value: string) => void; onSubmit: () => void; children: ReactNode;
}) {
	const inputs = useRef<(HTMLInputElement | null)[]>([]);
	return <QuestionGaps.Provider value={gap => gap >= 0 && gap < gaps.length && <input ref={input => { inputs.current[gap] = input; }}
		className="study-gap" value={values[gap] ?? ""} aria-label={`Blank ${gap + 1} of ${gaps.length}`} placeholder={gaps[gap]!.hint}
		size={Math.max(8, (values[gap] || gaps[gap]!.hint || "").length + 1)} autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false}
		onChange={event => onChange(gap, event.target.value)}
		onKeyDown={event => {
			if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
			event.preventDefault();
			const next = inputs.current.findIndex((input, i) => i !== gap && !!input && !input.value.trim());
			if (next < 0 || event.metaKey || event.ctrlKey) onSubmit();
			else inputs.current[next]!.focus();
		}} />}>{children}</QuestionGaps.Provider>;
}

/** What the student typed in each gap, marked. The first accepted answer is in the tutor's own answer. */
export function AnsweredGaps({ gaps, children }: { gaps?: QuestionAnswerData["gaps"]; children: ReactNode }) {
	return <QuestionGaps.Provider value={gap => !gaps?.[gap] ? "____" : <span className="study-gap" data-correct={gaps[gap].correct}>
		{gaps[gap].given || "empty"}<GlyphMark kind={gaps[gap].correct ? "check" : "x"} className="size-3" />
		<span className="sr-only">{gaps[gap].correct ? " (right)" : " (not matched)"}</span>
	</span>}>{children}</QuestionGaps.Provider>;
}

/** A worked solution. With `onPick`, one line can be chosen. */
export function SolutionSteps({ steps, picked, correct, onPick }: { steps: readonly string[]; picked?: number; correct?: boolean; onPick?: (step: number) => void }) {
	const body = (step: string, i: number) => <><span>{i + 1}</span><span><ToolContentResponse>{step}</ToolContentResponse></span></>;
	return <div className="study-steps-list" role={onPick ? "radiogroup" : "list"} aria-label="Worked solution">
		{steps.map((step, i) => onPick
			? <button key={i} type="button" role="radio" aria-checked={picked === i + 1} onClick={() => onPick(i + 1)}>{body(step, i)}</button>
			: <div key={i} role="listitem" data-picked={picked === i + 1 || undefined} data-correct={picked === i + 1 ? correct : undefined}>{body(step, i)}</div>)}
	</div>;
}

const questionOf = ({ input }: PosedQuestion) => String((input as { question?: unknown }).question ?? "");
export const debateClaim = (rounds: readonly PosedQuestion[]) => rounds[0] ? questionOf(rounds[0]) : "";

/** The exchange after the claim, oldest first. */
export function DebateThread({ rounds }: { rounds: readonly PosedQuestion[] }) {
	return <dl className="study-debate">
		{rounds.map((round, i) => <div key={i} className="contents">
			{i > 0 && <><dt>Tutor</dt><dd><ToolContentResponse>{questionOf(round)}</ToolContentResponse></dd></>}
			{round.answer?.text && <><dt>You</dt><dd className="whitespace-pre-wrap">{round.answer.text}</dd></>}
			{round.answer?.endedDebate && !round.answer.text && <><dt>You</dt><dd className="text-muted-foreground">Ended the debate</dd></>}
		</div>)}
	</dl>;
}

export function CodeField({ value, language, onChange, onSubmit }: { value: string; language?: string; onChange: (value: string) => void; onSubmit: () => void }) {
	const hint = useId();
	// Escape lets the next Tab leave the box, so the keyboard is never trapped.
	const leaving = useRef(false);
	const keyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
		if (event.key === "Escape") { event.stopPropagation(); leaving.current = true; return; }
		if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); return onSubmit(); }
		if (event.nativeEvent.isComposing) return;
		const box = event.currentTarget, { selectionStart: start, selectionEnd: end } = box;
		const insert = event.key === "Tab" && !event.shiftKey && !leaving.current ? "    "
			: event.key === "Enter" ? "\n" + /^[ \t]*/.exec(value.slice(value.lastIndexOf("\n", start - 1) + 1, start))![0] : undefined;
		if (event.key !== "Shift") leaving.current = false;
		if (insert === undefined) return;
		event.preventDefault();
		// Keeps the browser's own undo history where it is supported.
		if (!box.ownerDocument.execCommand?.("insertText", false, insert)) {
			onChange(value.slice(0, start) + insert + value.slice(end));
			requestAnimationFrame(() => box.setSelectionRange(start + insert.length, start + insert.length));
		}
	};
	return <>
		<textarea className="study-code-box" value={value} aria-label={language ? `Your code, in ${language}` : "Your code"} aria-describedby={hint}
			rows={Math.min(16, Math.max(5, value.split("\n").length + 1))} wrap="off" autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false}
			onChange={event => onChange(event.target.value)} onKeyDown={keyDown} />
		<p id={hint} className="study-code-hint">Your tutor reads the code. It isn&apos;t run. Press Esc, then Tab, to leave the box.</p>
	</>;
}

/** What the student wrote about a line, without the line itself. */
export const withoutLine = (text?: string) => text?.replace(/^(?:Line \d+|No mistake)(?:: |$)/, "");

/** The row under a question: another type on the left, the ways to answer on the right. */
export function QuestionActions({ style, probe, disabled, onAskAs, children }: {
	style: QuestionStyle; probe: boolean; disabled?: boolean; onAskAs: (style: QuestionStyle) => void; children?: ReactNode;
}) {
	const [open, setOpen] = useState(false);
	const id = useId();
	// A debate has its own way out.
	const offered = style === "debate" ? [] : (Object.keys(QUESTION_STYLES) as QuestionStyle[]).filter(other => other !== style && !(probe && other === "debate"));
	return <div className="study-actions">
		{style === "debate" || <button type="button" className="study-ask-as" aria-expanded={open} aria-controls={id} disabled={disabled} onClick={() => setOpen(!open)}>Ask another way</button>}
		{children}
		{open && <div id={id} role="group" aria-label="Ask the same question as">
			{offered.map(other => <button key={other} type="button" disabled={disabled} onClick={() => onAskAs(other)}>{QUESTION_STYLES[other]}</button>)}
			<small>It doesn&apos;t count as a wrong answer.</small>
		</div>}
	</div>;
}

export const debateProgress = (round: number) => `Round ${round} of at most ${MAX_DEBATE_ROUNDS}`;

/** The student's reply to a written question, in the transcript. */
export function AnsweredWritten({ answer, input, debate }: { answer: QuestionAnswerData; input: WrittenFields & { question: string }; debate?: Debate }) {
	const format = answer.format ?? writtenFormat(input);
	if (format === "debate") return <DebateThread rounds={debate?.rounds ?? [{ tool: "explain", input, answer }]} />;
	return <>
		{format === "find_mistake" && <SolutionSteps steps={input.steps ?? []} picked={answer.step} correct={answer.correct} />}
		{answer.dontKnow ? <p className="text-sm text-muted-foreground">Answered “I don&apos;t know”.</p>
			: format === "code" ? <pre className="study-code-box" tabIndex={0} aria-label="Your code">{answer.text}</pre>
			: null}
	</>;
}
