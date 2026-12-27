import { randomUUID } from "node:crypto";
import { z } from "zod";
import { EFFORTS } from "../../lib/hosted-debug.ts";
import { readBoundedJson } from "../server/custom-provider-body.ts";
import { chatStore } from "../store/chats.ts";
import { signApp } from "./auth.ts";
import { ids } from "./db.ts";
import { debugMode, exportCalls, listCalls, readCall, recordCall, withPrompt } from "./debug.ts";
import { changeBody, changeTranscript, EditError, readTranscript } from "./debug-transcript.ts";
import { StorageQuotaExceeded } from "./errors.ts";
import { stream } from "./maintenance.ts";
import { callGateway, gateway, type Role } from "./policy.ts";
import { currentUid, runDetached } from "./tenant.ts";

const failure = (status: number, error: string) => Response.json({ error }, { status });
const missing = () => failure(404, "Not found");
const replayBody = z.strictObject({ model: z.string().min(1).max(200), effort: z.enum(EFFORTS), prompt: z.string().trim().min(1).max(400_000).optional() });

/** Sends a recorded request again. Tools don't run and nothing reaches the session: the reply is only recorded. */
function replay(id: string, { model, effort, prompt }: z.infer<typeof replayBody>) {
	const detail = readCall(id);
	if (!detail || detail.call.role === "safety") return missing();
	const { call, messages, tools } = detail;
	if (messages.some(message => message === null) || (call.tools && tools === null)) return failure(410, "Part of that request is no longer stored, so it can’t be repeated.");
	const uid = currentUid();
	const role = call.role as Role;
	let body = JSON.stringify({ ...call.body, model, messages, ...(call.tools && { tools }), stream: true });
	if (prompt) body = withPrompt(body, prompt);
	const next = randomUUID();
	void runDetached(async () => {
		const init = { method: "POST", body, headers: { "content-type": "application/json", "x-uuais-app-auth": signApp({ uid, chatId: call.chatId ?? null, role, debug: true, replay: { model, effort } }, 300) } };
		const recorder = recordCall({ id: next, role, chatId: call.chatId, replayOf: id, ...(prompt && { promptReplaced: true }) }, init);
		try {
			const response = await fetch(gateway() + "/ai/v1/chat/completions", { ...init, redirect: "error", cache: "no-store", signal: AbortSignal.timeout(9 * 60_000) });
			await (recorder?.follow(response) ?? response).arrayBuffer();
		} catch (error) { recorder?.fail(error); }
	}, false, call.chatId).catch(() => {});
	return Response.json({ id: next }, { status: 202 });
}

/** `/api/hosted/debug/…`. Anyone without debug mode gets the same answer as for a path that doesn't exist. */
export async function debugRequest(request: Request, path: string[]): Promise<Response> {
	if (!debugMode()) return missing();
	const [kind, id, action] = path;
	const get = request.method === "GET";
	if (kind === "calls" && !id && get) {
		const chat = new URL(request.url).searchParams.get("chat") ?? undefined;
		const record = chat ? chatStore.getChat(chat) : null;
		if (chat && !record) return missing();
		return Response.json({ ...listCalls(chat), title: record?.title ?? null, chats: Object.fromEntries(chat ? [] : chatStore.listChats().map(entry => [entry.id, entry.title])) });
	}
	if (kind === "calls" && id && !action && get) return Response.json(readCall(id) ?? { error: "Not found" }, { status: ids("debug-call").includes(id) ? 200 : 404 });
	if (kind === "calls" && id && action === "replay" && request.method === "POST") {
		const body = replayBody.safeParse(await readBoundedJson(request, 2 * 1024 * 1024).catch(() => null));
		return body.success ? replay(id, body.data) : failure(400, "Choose a model and a thinking level.");
	}
	if (kind === "models" && !id && get) {
		try { return Response.json(await (await callGateway("/internal/debug/models")).json()); }
		catch { return failure(502, "The list of models isn’t available right now."); }
	}
	if (kind === "sessions" && id && action === "export" && get && chatStore.getChat(id)) {
		return stream(function* () { for (const text of exportCalls(id)) yield new TextEncoder().encode(text); }(), "application/json", `debug-${id}.json`);
	}
	if (kind === "sessions" && id && action === "transcript") {
		if (get) {
			const transcript = readTranscript(id);
			return transcript ? Response.json(transcript) : missing();
		}
		if (request.method !== "PUT") return missing();
		const body = changeBody.safeParse(await readBoundedJson(request, 20 * 1024 * 1024).catch(() => null));
		if (!body.success) return failure(400, "That change could not be read.");
		try { return Response.json(await changeTranscript(id, body.data)); }
		catch (error) {
			if (error instanceof EditError) return failure(error.status, error.message);
			if (error instanceof StorageQuotaExceeded) return failure(413, "The storage for this account is full.");
			throw error;
		}
	}
	return missing();
}
