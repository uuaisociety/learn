/** Hosted: nothing written in an answer box is lost to a stale connection.
 *
 * After a while without activity the server locks the session, and the next
 * request sends the page through the unlock page and back. What was written
 * waits in this tab, bound to the account like the composer's draft, and an
 * answer that was on its way is sent once the lesson is open again. When only
 * the network is gone, the page stays and the answer goes when it is back. */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { activeProblemOccurrenceOf, pendingQuestionOf, type ChatInput, type LhMessage, type QuestionDraft, type QuestionFormDraft } from "@/src/core";
import type { UnsentInput } from "../session-core";
import { registerDraft } from "./session-access";

type StoredForm = Omit<QuestionFormDraft, "selection"> & { selection: Omit<QuestionFormDraft["selection"], "selected"> & { selected: number[] } };
interface Kept {
	question?: { id: string; form?: StoredForm; reading: string };
	problem?: { id: string; text: string };
	/** The answer that was on its way. */
	send?: UnsentInput["input"];
	/** How many times the page has left with it. */
	left: number;
}
/** A session that locks again at once must not send the page round and round. */
const MAX_RETURNS = 2;

const store = (form: QuestionFormDraft): StoredForm => ({ ...form, selection: { ...form.selection, selected: [...form.selection.selected] } });
export const sameForm = (a: QuestionFormDraft | undefined, b: QuestionFormDraft) => !!a && JSON.stringify(store(a)) === JSON.stringify(store(b));
const written = (form: QuestionFormDraft | undefined, reading: string) => !!reading.trim() || !!form &&
	(form.selection.selected.size > 0 || form.selection.dontKnow || form.selection.otherSelected || form.step !== undefined || !!(form.thinking + form.other + form.text + (form.gaps ?? []).join("")).trim());
const withImages = (input: UnsentInput["input"]) => input.type === "answer" ? Object.values(input.answer.images ?? {}).some(images => images?.length) : !!input.images?.length;

export function useKeptAnswer({ messages, ready, readUnsent, questionDraft, saveQuestionDraft, reading, practice, onReading, onPractice, send }: {
	messages: readonly LhMessage[];
	/** The page can send now. */
	ready: boolean;
	readUnsent: () => UnsentInput | null;
	questionDraft: (key: string) => QuestionDraft | undefined;
	saveQuestionDraft: (key: string, draft: QuestionDraft) => void;
	reading: RefObject<string>;
	practice: RefObject<string>;
	onReading: (text: string) => void;
	onPractice: (text: string) => void;
	send: (input: ChatInput, onAccepted?: () => void, questionKey?: string) => Promise<boolean>;
}) {
	/** Changes when a box must start again from what was kept. */
	const [revision, setRevision] = useState(0);
	const left = useRef(0);
	const queued = useRef<{ input: UnsentInput["input"]; key?: string } | null>(null);
	const live = useRef({ messages, onReading, onPractice }); live.current = { messages, onReading, onPractice };

	const read = useCallback(() => {
		const unsent = readUnsent(), input = unsent?.input;
		const kept: Kept = { left: left.current + 1, ...(input && !withImages(input) && { send: input }) };
		// The practice box takes its text back when the connection fails, so then the box is right.
		if (input?.type === "thinking" && !unsent!.lost) return JSON.stringify({ ...kept, problem: { id: input.problemCallId, text: input.text } } satisfies Kept);
		const pending = pendingQuestionOf(live.current.messages);
		const key = unsent?.questionKey ?? pending?.key, id = input?.type === "answer" ? input.toolCallId : pending?.toolCallId;
		if (key && id) {
			const draft = questionDraft(key), text = input ? draft?.readingThinking ?? "" : reading.current;
			return written(draft?.form, text) ? JSON.stringify({ ...kept, question: { id, reading: text, ...(draft?.form && { form: store(draft.form) }) } } satisfies Kept) : "";
		}
		const problem = activeProblemOccurrenceOf(live.current.messages);
		return problem && practice.current.trim() ? JSON.stringify({ left: kept.left, problem: { id: problem.toolCallId, text: practice.current } } satisfies Kept) : "";
	}, [readUnsent, questionDraft, reading, practice]);

	const restore = useCallback((value: string) => {
		const kept = JSON.parse(value) as Kept, again = kept.left <= MAX_RETURNS ? kept.send : undefined;
		left.current = kept.left;
		// Only for the same question, still open. The record decides, so an answer that arrived is not sent twice.
		const pending = pendingQuestionOf(live.current.messages), problem = activeProblemOccurrenceOf(live.current.messages);
		if (kept.question && pending?.toolCallId === kept.question.id) {
			const { form, reading: text } = kept.question;
			saveQuestionDraft(pending.key, { readingThinking: text, ...(form && { form: { ...form, selection: { ...form.selection, selected: new Set(form.selection.selected) } } }) });
			live.current.onReading(text);
			if (again?.type === "answer") queued.current = { key: pending.key, input: { ...again,
				...(again.occurrence && { occurrence: { messageId: pending.messageId, contentIndex: pending.contentIndex, toolCallId: pending.toolCallId, toolName: pending.tool } }) } };
		} else if (kept.problem && !pending && problem?.toolCallId === kept.problem.id) {
			if (again?.type === "thinking") queued.current = { input: { ...again, ...(again.occurrence && { occurrence: problem }) } };
			else live.current.onPractice(kept.problem.text);
		} else return;
		setRevision(revision => revision + 1);
	}, [saveQuestionDraft]);

	useLayoutEffect(() => process.env.LH_HOSTED === "1" ? registerDraft(read, restore, ":answer") : undefined, [read, restore]);
	useEffect(() => {
		const next = queued.current;
		if (!next || !ready) return;
		queued.current = null;
		void send(next.input, () => { left.current = 0; }, next.key);
	}, [revision, ready, send]);
	return revision;
}

/** Calls `back` once the server answers again. */
export function useWhenBack(waiting: boolean, back: () => void) {
	const latest = useRef(back); latest.current = back;
	useEffect(() => {
		if (!waiting) return;
		let live = true, checking = false, pause = 2000;
		let timer: ReturnType<typeof setTimeout>;
		const check = async () => {
			if (checking) return;
			checking = true;
			clearTimeout(timer);
			const ok = await fetch("/api/models", { cache: "no-store" }).then(response => response.ok, () => false);
			checking = false;
			if (!live) return;
			if (ok) return latest.current();
			timer = setTimeout(check, pause = Math.min(pause * 1.5, 15_000));
		};
		const now = () => { void check(); };
		timer = setTimeout(check, pause);
		window.addEventListener("online", now);
		return () => { live = false; clearTimeout(timer); window.removeEventListener("online", now); };
	}, [waiting]);
}
