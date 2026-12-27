import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import type { Transcript, TranscriptMessage } from "../../lib/hosted-debug.ts";
import type { ChatRecord } from "../core/contracts/chat.ts";
import type { PlanTree } from "../core/contracts/plan.ts";
import { emit } from "../core/events.ts";
import { toLlmMessages, type LhMessage } from "../core/native-messages.ts";
import { compactionInFlight } from "../server/compaction.ts";
import { sideChats } from "../server/side-chat.ts";
import { isTurnRunning } from "../server/turn-liveness.ts";
import { clearTurnFailureNotice } from "../server/turn-runs.ts";
import { chatStore } from "../store/chats.ts";
import { access, ids, read, write } from "./db.ts";
import { readPart, readPrompt, savePart, savePrompt, trim } from "./debug.ts";
import { callGateway } from "./policy.ts";
import { currentUid } from "./tenant.ts";

/** Debug mode: read, edit and rewind a session's transcript. Every change keeps the version before it. */

interface Version { id: string; at: number; label: string; messages: string[]; tree?: PlanTree; sideChats?: ChatRecord["sideChats"]; prompt: string | null }

export class EditError extends Error {
	status: number;
	constructor(message: string, status = 400) { super(message); this.status = status; }
}

const revisionOf = ({ messages, sideChats }: ChatRecord, prompt: string | null) =>
	createHash("sha256").update(JSON.stringify([messages, sideChats ?? [], prompt])).digest("base64url").slice(0, 22);
const busy = (chatId: string) => isTurnRunning(chatId) || compactionInFlight(chatId) || Object.keys(sideChats.list(chatId)?.answering ?? {}).length > 0;

// ── Pictures ────────────────────────────────────────────────────────────────────
// Kept out of the page and of the text being edited: each is named by its place in the original message.

const PICTURE = /^\[picture (\d+)\]$/;
function eachPicture(value: unknown, visit: (data: string) => string): unknown {
	if (Array.isArray(value)) return value.map(entry => eachPicture(entry, visit));
	if (!value || typeof value !== "object") return value;
	const picture = "mimeType" in value;
	return Object.fromEntries(Object.entries(value).map(([key, field]) =>
		[key, picture && key === "data" && typeof field === "string" ? visit(field) : eachPicture(field, visit)]));
}
function hidePictures(message: LhMessage) {
	let count = 0;
	return eachPicture(message, () => `[picture ${++count}]`) as TranscriptMessage;
}
function restorePictures(edited: unknown, original: LhMessage) {
	const pictures: string[] = [];
	eachPicture(original, data => { pictures.push(data); return data; });
	return eachPicture(edited, data => {
		const kept = pictures[Number(PICTURE.exec(data)?.[1]) - 1];
		if (!kept) throw new EditError("A picture can be removed from a message, but not added or changed.");
		return kept;
	});
}

// ── Editing ─────────────────────────────────────────────────────────────────────

const text = z.looseObject({ type: z.literal("text"), text: z.string() });
const image = z.looseObject({ type: z.literal("image"), data: z.string(), mimeType: z.string() });
const contents: Record<string, z.ZodType> = {
	user: z.union([z.string(), z.array(z.union([text, image]))]),
	toolResult: z.array(z.union([text, image])),
	custom: z.string(),
	assistant: z.array(z.union([
		text, z.looseObject({ type: z.literal("thinking"), thinking: z.string() }),
		z.looseObject({ type: z.literal("toolCall"), id: z.string().min(1), name: z.string().min(1), arguments: z.record(z.string(), z.unknown()) }),
	])),
};

/** Only what the model or the page reads can change. Provider, usage and timestamps stay as they were. */
function edited(original: LhMessage, change: Record<string, unknown>): LhMessage {
	const next = restorePictures(change, original) as Record<string, unknown>;
	const content = contents[original.role]!.safeParse(next.content);
	if (!content.success) throw new EditError("That message no longer has the shape the app expects. Check its content.");
	const out = { ...original, content: content.data } as LhMessage;
	if (out.role === "assistant") {
		// A provider signs its own thinking and refuses it once the text differs.
		const signed = new Set((original.content as { type: string }[]).filter(part => part.type === "thinking").map(part => JSON.stringify(part)));
		out.content = out.content.map(part => part.type !== "thinking" || signed.has(JSON.stringify(part)) ? part : { type: "thinking", thinking: part.thinking });
	}
	if (out.role === "toolResult") {
		if (typeof next.isError === "boolean") out.isError = next.isError;
		if (next.details !== undefined) out.details = next.details as typeof out.details;
	}
	// The page draws plans and cards straight from these, and would fail on a shape it doesn't know.
	if ((out.role === "custom" || (out.role === "toolResult" && out.toolName === "plan_init")) && JSON.stringify(next.details) !== JSON.stringify((original as { details?: unknown }).details))
		throw new EditError("The data behind a plan or a card can’t be edited. Change its text, remove it, or rewind to before it.");
	return out;
}

const callIds = (message: LhMessage) => message.role === "assistant" ? message.content.flatMap(part => part.type === "toolCall" ? [part.id] : []) : [];

function check(messages: readonly LhMessage[]) {
	if (!messages.some(message => message.role !== "custom" || message.customType !== "plan-block")) throw new EditError("Keep at least one message.");
	const calls = new Set<string>();
	for (const message of messages) {
		for (const id of callIds(message)) calls.add(id);
		if (message.role === "toolResult" && !calls.has(message.toolCallId))
			throw new EditError(`The result of ${message.toolName} has no tool call before it. Remove both, or keep both.`);
	}
	try { toLlmMessages(messages as LhMessage[]); }
	catch { throw new EditError("The app can’t turn this transcript into a request. Check the messages you changed."); }
}

/** The plan is written only by its tool, whose saved result holds the whole of it. */
function planAt(messages: readonly LhMessage[]): PlanTree | undefined {
	for (const message of [...messages].reverse()) {
		if (message.role !== "toolResult" || message.toolName !== "plan_init" || message.isError) continue;
		const details = message.details as { ok?: unknown; tree?: PlanTree } | undefined;
		if (details?.ok === true && details.tree) return details.tree;
	}
}

function saveVersion(record: ChatRecord, label: string) {
	const { id: chatId, messages, tree, sideChats } = record;
	access(db => {
		const version: Version = { id: randomUUID(), at: Date.now(), label, messages: messages.map(message => savePart(db, message, chatId)), tree, sideChats, prompt: readPrompt(chatId) };
		write("debug-version", version.id, version, { chatId }, db);
		trim(db);
	});
}

function replace(record: ChatRecord, messages: LhMessage[], tree: PlanTree | undefined, sideChats: ChatRecord["sideChats"]) {
	const { tree: _tree, sideChats: _sideChats, ...rest } = record;
	write("chat", record.id, { ...rest, messages, updatedAt: new Date().toISOString(), ...(tree && { tree }), ...(sideChats?.length && { sideChats }) });
}

const count = (n: number) => `${n} message${n === 1 ? "" : "s"}`;
const messageChange = z.strictObject({ id: z.string(), message: z.record(z.string(), z.unknown()).optional() });
export const changeBody = z.union([
	z.strictObject({ revision: z.string(), messages: z.array(messageChange).max(20_000) }),
	z.strictObject({ revision: z.string(), version: z.uuid() }),
	z.strictObject({ revision: z.string(), prompt: z.string().trim().min(1).max(400_000).nullable() }),
]);

/** One change, all or nothing. The session first leaves the comparison between tutors, as it no longer shows what a tutor did. */
export async function changeTranscript(chatId: string, change: z.infer<typeof changeBody>) {
	const current = () => {
		const record = chatStore.getChat(chatId);
		if (!record) throw new EditError("Not found", 404);
		if (busy(chatId)) throw new EditError("The tutor is writing in this session. Try again when it has finished.", 409);
		if (revisionOf(record, readPrompt(chatId)) !== change.revision) throw new EditError("The session changed since you opened it. Reload it to continue.", 409);
		return record;
	};
	const apply = (record: ChatRecord) => {
		if ("prompt" in change) {
			saveVersion(record, change.prompt === null ? "Before going back to the usual system prompt" : "Before changing the system prompt");
			savePrompt(chatId, change.prompt);
			return;
		}
		if ("version" in change) {
			const version = ids("debug-version", chatId).includes(change.version) ? read<Version>("debug-version", change.version) : null;
			const messages = version?.messages.map(part => readPart<LhMessage>(part));
			if (!version || !messages?.every(message => message !== null)) throw new EditError("That version is no longer stored in full.", 410);
			saveVersion(record, `Before going back to the version from ${new Date(version.at).toISOString().slice(0, 16).replace("T", " ")} UTC`);
			replace(record, messages, version.tree, version.sideChats);
			savePrompt(chatId, version.prompt);
			return;
		}
		const wanted = new Map(change.messages.map((entry, index) => [entry.id, { ...entry, index }]));
		if (wanted.size !== change.messages.length) throw new EditError("A message is listed twice.");
		let changed = 0, last = -1;
		const kept: LhMessage[] = [];
		for (const original of record.messages) {
			const entry = wanted.get(original.id);
			if (!entry) continue;
			if (entry.index < last) throw new EditError("Messages can’t change places.");
			last = entry.index;
			kept.push(entry.message ? edited(original, entry.message) : original);
			if (entry.message) changed++;
		}
		if (kept.length !== wanted.size) throw new EditError("The session changed since you opened it. Reload it to continue.", 409);
		// A plan card shows one plan call, and goes with it.
		const calls = new Set(kept.flatMap(callIds));
		const messages = kept.filter(message => message.role !== "custom" || message.customType !== "plan-block" || calls.has((message.details as { planCallId: string }).planCallId));
		const removed = record.messages.length - messages.length;
		if (!changed && !removed) return;
		check(messages);
		const left = new Set(messages.map(message => message.id));
		saveVersion(record, `Before ${[changed && `editing ${count(changed)}`, removed && `removing ${count(removed)}`].filter(Boolean).join(" and ")}`);
		replace(record, messages, planAt(messages), record.sideChats?.filter(thread => left.has(thread.anchor.messageId)));
	};
	// Check before asking the gateway, and again after: the session can move on meanwhile.
	current();
	await callGateway("/internal/debug/exclude", { uid: currentUid(), chatId }).then(res => res.body?.cancel(), () => {
		throw new EditError("The session could not be taken out of the tutor comparison, so nothing was changed. Try again.", 502);
	});
	access(() => apply(current()));
	clearTurnFailureNotice(chatId);
	emit("chats-changed", {});
	return readTranscript(chatId)!;
}

export function readTranscript(chatId: string): Transcript | null {
	const record = chatStore.getChat(chatId);
	if (!record) return null;
	const prompt = readPrompt(chatId);
	return {
		revision: revisionOf(record, prompt), title: record.title, running: busy(chatId), prompt, messages: record.messages.map(hidePictures),
		versions: ids("debug-version", chatId).map(id => read<Version>("debug-version", id)!).sort((a, b) => b.at - a.at)
			.map(({ id, at, label, messages }) => ({ id, at, label, messages: messages.length })),
	};
}
