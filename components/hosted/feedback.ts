import type { FeedbackReason, FeedbackState, ItemRating, ItemTarget } from "../../lib/hosted-feedback.ts";

export { answeredQuestions, feedbackReasons, lessonCheckDue, MAX_LESSON_NOTE } from "../../lib/hosted-feedback.ts";
export type { FeedbackReason, FeedbackState, ItemRating, ItemTarget } from "../../lib/hosted-feedback.ts";

async function request<T>(url: string, body?: unknown): Promise<T> {
	const response = await fetch(url, body === undefined ? { cache: "no-store" } : {
		method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
	});
	if (!response.ok) throw new Error("Feedback request failed");
	return response.json();
}

const forChat = (chatId: string) => "/api/hosted/feedback?chatId=" + encodeURIComponent(chatId);

export const readFeedback = (chatId: string) => request<FeedbackState>(forChat(chatId));

// Prefer the answer-result message id for quizzes. Tool call ids can recur.
export function rateItem(chatId: string, target: ItemTarget, item: string, value: Exclude<ItemRating["value"], "cleared">, reasons: FeedbackReason[] = []) {
	return request<FeedbackState>(forChat(chatId), { target, item, value, reasons });
}
export function clearRating(chatId: string, target: ItemTarget, item: string) {
	return request<FeedbackState>(forChat(chatId), { target, item, value: "cleared", reasons: [] });
}
export function rateLesson(chatId: string, value: "up" | "down", note: string, excerpt: boolean) {
	return request<FeedbackState>(forChat(chatId), { target: "lesson", value, ...(note.trim() && { note: note.trim() }), excerpt });
}
