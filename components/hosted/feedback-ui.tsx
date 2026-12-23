"use client";

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { ThumbsDown, ThumbsUp, X } from "lucide-react";
import {
	claimSessionQuestion, clearRating, dismissSessionQuestion, eligibleForSessionQuestion, feedbackReasons,
	rateItem, rateSession, readFeedback, type FeedbackReason, type FeedbackState, type ItemTarget, type SessionScore,
} from "./feedback";
import { UUAIS_UI } from "./flags";

const labels: Record<FeedbackReason, string> = {
	unknown_terms: "Used terms I didn't know", too_fast: "Too fast", too_slow: "Too slow or easy",
	answer_key: "Wrong or unclear answer key", off_topic: "Off topic", other: "Other",
};
const Feedback = createContext<{ chatId: string; state?: FeedbackState } | null>(null);

export function FeedbackProvider({ chatId, children }: { chatId: string; children: ReactNode }) {
	const [state, setState] = useState<FeedbackState>();
	useEffect(() => {
		if (!UUAIS_UI) return;
		let active = true;
		void readFeedback(chatId).then(saved => { if (active) setState(saved); }).catch(() => {});
		return () => { active = false; };
	}, [chatId]);
	return UUAIS_UI ? <Feedback.Provider value={{ chatId, state }}>{children}</Feedback.Provider> : children;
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

export function SessionFeedback({ tutorTurns, questionOpen, pauseId, busy }: {
	tutorTurns: number; questionOpen: boolean; pauseId: string | null; busy: boolean;
}) {
	const context = useContext(Feedback);
	const [claimed, setClaimed] = useState(false);
	const attempted = useRef<string | null>(null);
	const chatId = context?.chatId;
	const initial = context?.state;
	// A tab can outlive the sitting in which another chat won. Recheck
	// that temporary veto at a new pause without polling the idle session.
	const [refresh, setRefresh] = useState<{ pauseId: string; state: FeedbackState }>();
	const state = refresh?.pauseId === pauseId ? refresh.state : initial;
	useEffect(() => {
		if (!chatId || !pauseId || busy || questionOpen || !initial?.sittingClaimed || initial.promptClaimed || initial.session || claimed) return;
		let active = true;
		void readFeedback(chatId).then(state => { if (active) setRefresh({ pauseId, state }); }).catch(() => {});
		return () => { active = false; };
	}, [chatId, initial, busy, questionOpen, pauseId, claimed]);
	useEffect(() => {
		if (!chatId || !state || busy || claimed || !pauseId || attempted.current === pauseId) return;
		if (!eligibleForSessionQuestion({ tutorTurns, questionOpen, pause: "step_closed", state })) return;
		attempted.current = pauseId;
		void claimSessionQuestion(chatId).then(won => { if (won) setClaimed(true); }).catch(() => {});
	}, [chatId, state, busy, claimed, tutorTurns, questionOpen, pauseId]);
	if (!chatId || !claimed) return null;
	return <ClosingCard chatId={chatId} hidden={questionOpen || busy} />;
}

function ClosingCard({ chatId, hidden }: { chatId: string; hidden: boolean }) {
	const { value, change, open, saved, follow } = useRating<SessionScore | "dismissed">(undefined,
		next => next.value === "dismissed" ? dismissSessionQuestion(chatId) : rateSession(chatId, next.value, next.reasons));
	if (hidden || value === "dismissed") return null;
	if (saved && !open) return <p role="status" className="study-feedback study-receipt">Thanks, noted.</p>;
	return <section className="study-feedback study-closing" aria-label="Was this session helpful?">
		<button type="button" className="study-dismiss" aria-label="Dismiss" onClick={() => change("dismissed", false)}><X size={16} aria-hidden /></button>
		<h3>Was this session helpful?</h3>
		<p>One tap. It helps us improve the tutor.</p>
		<div className="study-scale">
			{([1, 2, 3, 4, 5] as const).map(score => <button key={score} type="button" aria-pressed={score === value}
				onClick={() => change(score, score <= 2)}>{score}</button>)}
		</div>
		<div className="study-scale-ends"><span>Not really</span><span>Very</span></div>
		{follow}
	</section>;
}
