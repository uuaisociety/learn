"use client";

import { createContext, useContext, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { ThumbsDown, ThumbsUp } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
	clearRating, feedbackReasons, lessonCheckDue, MAX_LESSON_NOTE, rateItem, rateLesson, readFeedback,
	type FeedbackReason, type FeedbackState, type ItemTarget,
} from "./feedback";
import { UUAIS_UI } from "./flags";

const labels: Record<FeedbackReason, string> = {
	unknown_terms: "Used terms I didn't know", too_fast: "Too fast", too_slow: "Too slow or easy",
	answer_key: "Wrong or unclear answer key", off_topic: "Off topic", other: "Other",
};
const Feedback = createContext<{ chatId: string; state?: FeedbackState; setState: (state: FeedbackState) => void } | null>(null);

export function FeedbackProvider({ chatId, off = !UUAIS_UI, children }: { chatId: string; off?: boolean; children: ReactNode }) {
	const [state, setState] = useState<FeedbackState>();
	useEffect(() => {
		if (off) return;
		let active = true;
		void readFeedback(chatId).then(saved => { if (active) setState(saved); }).catch(() => {});
		return () => { active = false; setState(undefined); };
	}, [chatId, off]);
	return !off ? <Feedback.Provider value={{ chatId, state, setState }}>{children}</Feedback.Provider> : children;
}

type Choice<T> = { value: T; reasons: FeedbackReason[] };

// Render taps immediately, but post in order so a slow request can't undo
// the last chip or resurrect a cleared rating. Roll back a failed last tap.
function useRating<T>(initial: Choice<T> | undefined, write: (choice: Choice<T>) => Promise<FeedbackState>) {
	const [local, setLocal] = useState<Choice<T>>();
	const [saved, setSaved] = useState(false);
	const [open, setOpen] = useState(false);
	const confirmed = useRef<Choice<T> | undefined>(undefined);
	const queue = useRef(Promise.resolve());
	const choice = local ?? initial;
	function change(value: T, follow: boolean, reasons: FeedbackReason[] = []) {
		const next = { value, reasons };
		setLocal(next);
		setSaved(false);
		setOpen(follow);
		const pending = queue.current.then(() => write(next)).then(() => {
			confirmed.current = next;
			if (pending === queue.current) setSaved(true);
		}).catch(() => {
			if (pending !== queue.current) return;
			setLocal(confirmed.current);
			setSaved(!!confirmed.current);
			setOpen(false);
		});
		queue.current = pending;
	}
	useEffect(() => {
		if (!open) return;
		const timer = setTimeout(() => setOpen(false), 2600);
		return () => clearTimeout(timer);
	}, [open, local]);
	const follow = <div aria-live="polite" aria-atomic="true">
		{open && choice && <div className="study-reasons">
			{feedbackReasons.map(id => {
				const selected = choice.reasons.includes(id);
				return <button key={id} type="button" aria-pressed={selected} onClick={() => change(choice.value, true,
					selected ? choice.reasons.filter(reason => reason !== id) : [...choice.reasons, id])}>{labels[id]}</button>;
			})}
			<small>{saved && "Thanks, noted."}</small>
		</div>}
	</div>;
	return { value: choice?.value, change, open, saved, follow };
}

export function ItemFeedback({ target, item, children }: { target: ItemTarget; item: string; children?: ReactNode }) {
	const context = useContext(Feedback);
	if (!context) return children;
	return <ItemButtons key={item} {...context} target={target} item={item}>{children}</ItemButtons>;
}

function ItemButtons({ chatId, state, target, item, children }: {
	chatId: string; state?: FeedbackState; target: ItemTarget; item: string; children?: ReactNode;
}) {
	const initial = state?.items.find(entry => entry.target === target && entry.item === item);
	const { value, change, follow } = useRating(initial, next => next.value === "cleared"
		? clearRating(chatId, target, item) : rateItem(chatId, target, item, next.value, next.reasons));
	const quiz = target === "quiz";
	return <div className={quiz ? "study-feedback study-quiz-feedback" : "study-feedback study-turn-feedback"}>
		{children}
		<div className="study-rating">
			<span>{quiz ? "Good question?" : "Helpful?"}</span>
			{(["up", "down"] as const).map(direction => {
				const Icon = direction === "up" ? ThumbsUp : ThumbsDown;
				const pressed = direction === value;
				return <button key={direction} type="button" aria-label={direction === "up" ? "Helpful" : "Not helpful"}
					aria-pressed={pressed} disabled={!state || item.startsWith("c_")}
					onClick={() => change(pressed ? "cleared" : direction, !pressed && direction === "down")}>
					<Icon size={16} aria-hidden />
				</button>;
			})}
		</div>
		{follow}
	</div>;
}

/** Whether the student has to rate the lesson before the next question. False until the saved ratings have loaded. */
export function useLessonCheck(answered: number) {
	const context = useContext(Feedback);
	return !!context?.state && lessonCheckDue(answered, context.state);
}

export function LessonCheck({ answered }: { answered: number }) {
	const context = useContext(Feedback)!;
	const [value, setValue] = useState<"up" | "down">();
	const [note, setNote] = useState("");
	const [excerpt, setExcerpt] = useState(false);
	const [sending, setSending] = useState(false);
	const id = useId();
	async function send() {
		if (!value || sending) return;
		setSending(true);
		// A failed save must never keep a student from the lesson.
		context.setState(await rateLesson(context.chatId, value, note, excerpt)
			.catch(() => ({ ...context.state!, lessonAt: answered })));
	}
	return <section className="study-feedback study-check" aria-labelledby={id + "title"}>
		<h3 id={id + "title"}>How are the last few questions going?</h3>
		<div className="study-check-thumbs">
			{([["up", "Good", ThumbsUp], ["down", "Not good", ThumbsDown]] as const).map(([key, label, Icon]) =>
				<button key={key} type="button" aria-pressed={value === key} disabled={sending} onClick={() => setValue(key)}>
					<Icon size={18} aria-hidden />{label}
				</button>)}
		</div>
		<label htmlFor={id + "note"}>What worked, or what didn&apos;t? (optional)</label>
		<textarea id={id + "note"} rows={2} maxLength={MAX_LESSON_NOTE} value={note} disabled={sending} onChange={event => setNote(event.target.value)} />
		<label className="study-check-share">
			<input type="checkbox" checked={excerpt} disabled={sending} onChange={event => setExcerpt(event.target.checked)} />
			Include the last question, my answer and the tutor&apos;s reply
		</label>
		<div className="study-check-end">
			<p>UUAIS admins read this without your name.</p>
			<Button type="button" disabled={!value || sending} onClick={() => { void send(); }}>Continue</Button>
		</div>
	</section>;
}
