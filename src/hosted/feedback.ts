import { z } from "zod";
import { feedbackReasons, type FeedbackState, type ItemRating, type SessionRating } from "../../lib/hosted-feedback.ts";
import type { ChatRecord } from "../core/contracts/chat.ts";
import type { LhMessage } from "../core/native-messages.ts";
import type { QuestionAnswerData } from "../core/question-core.ts";
import { readBoundedJson } from "../server/custom-provider-body.ts";
import { feedbackItemHash } from "./auth.ts";
import { access, read, write } from "./db.ts";
import { metric, type QuizMetric } from "./policy.ts";
import { sittingClaimed, studyActivity } from "./study-sitting.ts";
import { currentUid } from "./tenant.ts";

const id = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const reasons = z.array(z.enum(feedbackReasons)).max(feedbackReasons.length)
	.refine(values => new Set(values).size === values.length);
const itemBody = z.strictObject({
	target: z.enum(["message", "quiz"]), item: z.string().min(1).max(512),
	value: z.enum(["up", "down", "cleared"]), reasons,
});
const sessionBody = z.strictObject({
	target: z.literal("session"), chatId: id, value: z.union([z.literal([1, 2, 3, 4, 5]), z.literal("dismissed")]), reasons,
});
const invalid = () => Response.json({ error: "Invalid request" }, { status: 400 });
const missing = () => Response.json({ error: "Not found" }, { status: 404 });

interface StoredFeedback extends Omit<FeedbackState, "sittingClaimed"> { resumedOn?: string }
function state(chatId: string): StoredFeedback {
	return read<StoredFeedback>("feedback", chatId) ?? { items: [] };
}
function publicState({ resumedOn: _day, ...ratings }: StoredFeedback) {
	return Response.json({ ...ratings, ...(sittingClaimed() && { sittingClaimed: true }) });
}

export function quizMetric(tool: string, answer: QuestionAnswerData): QuizMetric | undefined {
	if ((tool !== "quiz" && tool !== "probe") || answer.kind !== "quiz" || answer.dismissed) return;
	if (answer.dontKnow !== true && typeof answer.correct !== "boolean") return;
	const note = answer.thinking ?? answer.note;
	return {
		result: answer.dontKnow === true ? "dont_know" : answer.correct ? "correct" : "incorrect",
		kind: tool === "probe" ? "probe" : answer.questionType === "predict" ? "predict" : "check",
		note_is_question: typeof note === "string" && note.includes("?"),
	};
}

// The saved result id identifies a physical occurrence. An unambiguous tool
// call id is an alias, never a second rating for the same card.
function canonicalItem(messages: LhMessage[], { target, item }: ItemRating) {
	if (target === "message") return messages.find(m => m.role === "assistant" && m.id === item)?.id;
	let alias: string | undefined;
	let matches = 0;
	for (const message of messages) {
		if (message.role !== "toolResult" || message.isError || !message.details ||
			!quizMetric(message.toolName, message.details as unknown as QuestionAnswerData)) continue;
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
	if (params.size && (params.size !== 1 || !queryId.success)) return invalid();
	if (request.method === "GET") {
		if (!queryId.success) return invalid();
		return access(db => db.prepare("SELECT 1 FROM records WHERE kind='chat' AND id=?").get("chat:" + queryId.data)
			? publicState(state(queryId.data)) : missing());
	}
	if (request.method !== "POST") return missing();
	const body = await readBoundedJson(request, 4096).catch(() => null);
	const parsed = queryId.success ? itemBody.safeParse(body) : sessionBody.safeParse(body);
	if (!parsed.success) return invalid();
	const rating = parsed.data;
	const chatId = rating.target === "session" ? rating.chatId : queryId.data!;
	const result = access(() => {
		const chat = read<ChatRecord>("chat", chatId);
		if (!chat) return;
		const next = state(chatId);
		if (rating.target === "session") {
			const session: SessionRating = { value: rating.value, reasons: rating.reasons };
			next.session = session;
			studyActivity();
			write("feedback", chatId, next, { chatId });
			return { next, session };
		}
		const item = canonicalItem(chat.messages, rating);
		if (!item) return;
		studyActivity();
		const entry = { ...rating, item };
		next.items = next.items.filter(r => r.target !== rating.target || r.item !== item);
		if (entry.value !== "cleared") next.items.push(entry);
		const hashed = { ...entry, item: feedbackItemHash(chatId, item) };
		write("feedback", chatId, next, { chatId });
		return { next, hashed };
	});
	if (!result) return missing();
	if (result.session) metric("session_rating", currentUid(), chatId, result.session);
	else metric("rating", currentUid(), chatId, result.hashed);
	return publicState(result.next);
}

export async function claimFeedbackPrompt(request: Request, chatId: string) {
	const body = await readBoundedJson(request, 1024, true).catch(() => null);
	if (!z.strictObject({}).safeParse(body).success) return invalid();
	return access(db => {
		if (!db.prepare("SELECT 1 FROM records WHERE kind='chat' AND id=?").get("chat:" + chatId)) return missing();
		const next = state(chatId);
		if (!studyActivity(!next.promptClaimed && !next.session)) return Response.json({ claimed: false });
		next.promptClaimed = true;
		write("feedback", chatId, next, { chatId });
		return Response.json({ claimed: true });
	});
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
		studyActivity();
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
