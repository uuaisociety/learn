import { z } from "zod";
import {
	answeredQuestions, feedbackReasons, isRateable, lessonCheckDue, MAX_LESSON_NOTE, type FeedbackState, type ItemRating,
} from "../../lib/hosted-feedback.ts";
import type { ChatRecord } from "../core/contracts/chat.ts";
import type { LhMessage } from "../core/native-messages.ts";
import type { QuestionAnswerData } from "../core/question-core.ts";
import { readBoundedJson } from "../server/custom-provider-body.ts";
import { feedbackItemHash } from "./auth.ts";
import { access, read, write } from "./db.ts";
import { metric, sendLessonFeedback, type LessonExcerpt } from "./policy.ts";
import { currentUid } from "./tenant.ts";

const id = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const reasons = z.array(z.enum(feedbackReasons)).max(feedbackReasons.length)
	.refine(values => new Set(values).size === values.length);
const itemBody = z.strictObject({
	target: z.enum(["message", "quiz"]), item: z.string().min(1).max(512),
	value: z.enum(["up", "down", "cleared"]), reasons,
});
const lessonBody = z.strictObject({
	target: z.literal("lesson"), value: z.enum(["up", "down"]), note: z.string().trim().min(1).max(MAX_LESSON_NOTE).optional(),
	excerpt: z.boolean(),
});
const invalid = () => Response.json({ error: "Invalid request" }, { status: 400 });
const missing = () => Response.json({ error: "Not found" }, { status: 404 });

interface StoredFeedback extends FeedbackState { resumedOn?: string }
function state(chatId: string): StoredFeedback {
	return read<StoredFeedback>("feedback", chatId) ?? { items: [] };
}
const publicState = ({ items, lessonAt }: StoredFeedback) => Response.json({ items, lessonAt });

// The saved result id identifies a physical occurrence. An unambiguous tool
// call id is an alias, never a second rating for the same card.
function canonicalItem(messages: LhMessage[], { target, item }: ItemRating) {
	if (target === "message") return messages.find(m => m.role === "assistant" && m.id === item)?.id;
	let alias: string | undefined;
	let matches = 0;
	for (const message of messages) {
		if (message.role !== "toolResult" || message.isError || !message.details ||
			!isRateable(message.toolName, message.details as unknown as QuestionAnswerData)) continue;
		if (message.id === item) return item;
		if (message.toolCallId === item) {
			matches++;
			alias = message.id || item;
		}
	}
	return matches === 1 ? alias : undefined;
}

export async function feedbackRequest(request: Request) {
	const params = new URL(request.url).searchParams;
	const queryId = id.safeParse(params.get("chatId"));
	if (params.size !== 1 || !queryId.success) return invalid();
	const chatId = queryId.data;
	if (request.method === "GET") {
		return access(db => db.prepare("SELECT 1 FROM records WHERE kind='chat' AND id=?").get("chat:" + chatId)
			? publicState(state(chatId)) : missing());
	}
	if (request.method !== "POST") return missing();
	// A note may use four bytes a character.
	const parsed = z.discriminatedUnion("target", [itemBody.extend({ target: z.literal("message") }), itemBody.extend({ target: z.literal("quiz") }), lessonBody])
		.safeParse(await readBoundedJson(request, 8192).catch(() => null));
	if (!parsed.success) return invalid();
	const rating = parsed.data;
	const result = access(() => {
		const chat = read<ChatRecord>("chat", chatId);
		if (!chat) return;
		const next = state(chatId);
		if (rating.target === "lesson") {
			const answered = answeredQuestions(chat.messages);
			// Another tab already answered for these questions.
			if (!lessonCheckDue(answered.length, next)) return { next };
			next.lessonAt = answered.length;
			write("feedback", chatId, next, { chatId });
			return { next, lesson: { value: rating.value, note: rating.note,
				...(rating.excerpt && { excerpt: lessonExcerpt(chat.messages, answered.at(-1)!) }) } };
		}
		const item = canonicalItem(chat.messages, rating);
		if (!item) return;
		const entry = { ...rating, item };
		next.items = next.items.filter(r => r.target !== rating.target || r.item !== item);
		if (entry.value !== "cleared") next.items.push(entry);
		const hashed = { ...entry, item: feedbackItemHash(chatId, item) };
		write("feedback", chatId, next, { chatId });
		return { next, hashed };
	});
	if (!result) return missing();
	if (result.lesson) sendLessonFeedback(currentUid(), chatId, result.lesson);
	if (result.hashed) metric("rating", currentUid(), chatId, result.hashed);
	return publicState(result.next);
}

function prose(message: LhMessage) {
	if (message.role !== "assistant" || !Array.isArray(message.content)) return "";
	return message.content.map(part => part.type === "text" ? part.text : "").join("\n").trim();
}

/** What the student agreed to share: the last question they answered, their answer and the tutor's reply. */
export function lessonExcerpt(messages: readonly LhMessage[], index: number): LessonExcerpt {
	const answered = messages[index]!;
	let question = "", answer = "";
	if (answered.role === "toolResult") {
		const details = answered.details as unknown as QuestionAnswerData;
		const chosen = new Set(details.answers.map(a => a.label));
		question = [details.questionText, ...(details.options ?? []).map(o => "- " + o.label)].join("\n");
		const thinking = details.thinking ?? details.note;
		answer = [details.dontKnow ? "Don't know" : details.kind === "explain" ? details.text ?? "Ended the debate" : [...chosen].join(", "),
			details.dontKnow || details.correct === undefined ? "" : details.correct ? "(correct)" : "(not correct)",
			thinking && "\nThinking: " + thinking].filter(Boolean).join(" ");
	} else if (answered.role === "custom") {
		const { problemCallId, text } = answered.details as { problemCallId: string; text: string };
		for (const message of messages) {
			if (message.role !== "assistant" || !Array.isArray(message.content)) continue;
			const call = message.content.find(part => part.type === "toolCall" && part.id === problemCallId);
			if (call?.type === "toolCall") question = String((call.arguments as { statement?: unknown }).statement ?? "");
		}
		answer = text;
	}
	const reply = messages.slice(index + 1).map(prose).filter(Boolean).join("\n\n");
	return { question: question.slice(0, 4000), answer: answer.slice(0, 4000), reply: reply.slice(0, 8000) };
}

// Use the browser's calendar, including DST at both instants. Opening a chat
// never extends retention. The encrypted marker survives restarts and tabs.
export async function openedSession(request: Request, chatId: string) {
	const body = z.strictObject({ timeZone: z.string().min(1).max(128) })
		.safeParse(await readBoundedJson(request, 1024).catch(() => null));
	if (!body.success) return invalid();
	let calendar: Intl.DateTimeFormat;
	try { calendar = new Intl.DateTimeFormat("sv-SE", { timeZone: body.data.timeZone, dateStyle: "short" }); }
	catch { return invalid(); }
	const today = calendar.format(Date.now());
	const resumed = access(db => {
		const row = db.prepare("SELECT last_activity_at FROM records WHERE kind='chat' AND id=?").get("chat:" + chatId);
		if (!row) return;
		if (calendar.format(Number(row.last_activity_at)) >= today) return false;
		const next = state(chatId);
		if (next.resumedOn && next.resumedOn >= today) return false;
		next.resumedOn = today;
		write("feedback", chatId, next, { chatId });
		return true;
	});
	if (resumed === undefined) return missing();
	if (resumed) metric("session_resumed", currentUid(), chatId, {});
	return new Response(null, { status: 204 });
}
