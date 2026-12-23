import type { FeedbackReason, FeedbackState, ItemRating, ItemTarget, SessionScore } from "../../lib/hosted-feedback.ts";

export { eligibleForSessionQuestion, feedbackReasons } from "../../lib/hosted-feedback.ts";
export type { FeedbackReason, FeedbackState, ItemRating, ItemTarget, SessionScore } from "../../lib/hosted-feedback.ts";

async function request<T>(url: string, body?: unknown): Promise<T> {
	const response = await fetch(url, body === undefined ? { cache: "no-store" } : {
		method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
	});
	if (!response.ok) throw new Error("Feedback request failed");
	return response.json();
}

const endpoint = "/api/hosted/feedback";
const forChat = (chatId: string) => endpoint + "?chatId=" + encodeURIComponent(chatId);

export const readFeedback = (chatId: string) => request<FeedbackState>(forChat(chatId));
// Claim only after the eligibility check. Show the question only to the winning tab.
export const claimSessionQuestion = async (chatId: string) =>
	(await request<{ claimed: boolean }>(`/api/hosted/sessions/${encodeURIComponent(chatId)}/feedback-prompt`, {})).claimed;

// Prefer the answer-result message id for quizzes. Tool call ids can recur.
export function rateItem(chatId: string, target: ItemTarget, item: string, value: Exclude<ItemRating["value"], "cleared">, reasons: FeedbackReason[] = []) {
	return request<FeedbackState>(forChat(chatId), { target, item, value, reasons });
}
export function clearRating(chatId: string, target: ItemTarget, item: string) {
	return request<FeedbackState>(forChat(chatId), { target, item, value: "cleared", reasons: [] });
}
export function rateSession(chatId: string, value: SessionScore, reasons: FeedbackReason[] = []) {
	return request<FeedbackState>(endpoint, { target: "session", chatId, value, reasons });
}
export function dismissSessionQuestion(chatId: string) {
	return request<FeedbackState>(endpoint, { target: "session", chatId, value: "dismissed", reasons: [] });
}
