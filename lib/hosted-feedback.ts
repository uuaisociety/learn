export const feedbackReasons = ["unknown_terms", "too_fast", "too_slow", "answer_key", "off_topic", "other"] as const;
export type FeedbackReason = typeof feedbackReasons[number];
export type ItemTarget = "message" | "quiz";
export type SessionScore = 1 | 2 | 3 | 4 | 5;
export interface ItemRating {
	target: ItemTarget;
	item: string;
	value: "up" | "down" | "cleared";
	reasons: FeedbackReason[];
}
export interface SessionRating {
	value: SessionScore | "dismissed";
	reasons: FeedbackReason[];
}
export interface FeedbackState {
	items: ItemRating[];
	session?: SessionRating;
	promptClaimed?: boolean;
	sittingClaimed?: boolean;
}

export function eligibleForSessionQuestion(input: {
	tutorTurns: number;
	questionOpen: boolean;
	pause: "leaving" | "plan_completed" | "step_closed" | null;
	state: FeedbackState;
}) {
	return input.tutorTurns >= 8 && !input.questionOpen && input.pause !== null
		&& !input.state.sittingClaimed && !input.state.promptClaimed && !input.state.session;
}
