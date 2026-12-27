import { createHash, createHmac, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Agent } from "@earendil-works/pi-agent-core";
import type { CallDetail, CallReply, DebugCall, DebugTurn, GatewayDebug, MessageKey } from "../../lib/hosted-debug.ts";
import { access, ids, read, write, type Kind } from "./db.ts";
import type { Role } from "./policy.ts";
import { tenant, unlocked } from "./tenant.ts";

/**
 * Debug mode: records the owner's own model calls in their own sealed database. The gateway
 * grants it per sign-in (a listed superadmin), and nobody can see another account's calls: they
 * are sealed with that account's key. Recording must never change or break the call it watches.
 */
export const debugMode = () => tenant.getStore()?.debug === true;

const RAW_CHARS = 4 * 1024 * 1024;
export const storageLimit = { bytes: 200 * 1024 * 1024 };
const HIDDEN = "[hidden]";
const secret = /^(?:authorization|cookie|set-cookie|x-uuais-app-auth|x-uuais-debug)$/;

function plainHeaders(headers: Headers) {
	return Object.fromEntries([...headers].map(([name, value]) => [name, secret.test(name) ? HIDDEN : value]));
}

// ── Storage ─────────────────────────────────────────────────────────────────────

/** Calls outside a session (course chat, page reading) share the group "0". */
const group = (chatId?: string) => chatId ?? "0";
function save(db: DatabaseSync, kind: Kind, id: string, value: unknown, chatId?: string) {
	write(kind, id, value, { chatId: group(chatId) }, db);
}

/** Transcripts repeat from call to call. Store each distinct piece once per session, under an id only this account can compute. */
export function savePart(db: DatabaseSync, value: unknown, chatId?: string) {
	const { dataKey } = unlocked();
	const id = createHmac("sha256", dataKey).update("debug-part|" + group(chatId) + "|" + JSON.stringify(value)).digest("hex").slice(0, 40);
	const kept = db.prepare("UPDATE records SET last_activity_at=? WHERE id=?").run(Date.now(), "debug-part:" + id).changes;
	if (!kept) save(db, "debug-part", id, value, chatId);
	return id;
}
export const readPart = <T>(id: string | undefined): T | null => id ? read<T>("debug-part", id) : null;

/** Oldest first, so the most recent calls and versions always stay. */
export function trim(db: DatabaseSync) {
	const size = () => Number(db.prepare("SELECT coalesce(sum(length(content)),0) AS n FROM records WHERE key_kind='debug'").get()!.n);
	let left = size() - storageLimit.bytes;
	if (left <= 0) return;
	left += storageLimit.bytes * 0.1;
	const remove = db.prepare("DELETE FROM records WHERE id=?");
	for (const row of db.prepare("SELECT id, length(content) AS n FROM records WHERE key_kind='debug' AND kind<>'debug-prompt' ORDER BY last_activity_at, id").all()) {
		if (left <= 0) break;
		remove.run(String(row.id));
		left -= Number(row.n);
	}
}

/** A session can be deleted while its last call is still arriving. */
const chatExists = (db: DatabaseSync, chatId?: string) => !chatId || !!db.prepare("SELECT 1 FROM records WHERE id=? AND kind='chat'").get("chat:" + chatId);

function store(kind: "debug-call" | "debug-turn", id: string, chatId: string | undefined, build: (db: DatabaseSync) => unknown) {
	try {
		access(db => {
			if (!chatExists(db, chatId)) return;
			save(db, kind, id, build(db), chatId);
			trim(db);
		});
	} catch (error) { console.warn("Debug recording failed:", (error as Error)?.message === "locked" ? "locked" : (error as Error)?.name); }
}

// ── Recording a call ────────────────────────────────────────────────────────────

type Body = Record<string, unknown> & { messages?: Record<string, unknown>[]; tools?: { function?: { name?: string } }[] };

/** Cache markers move to the newest message on every call. They say nothing about what the message contains. */
function comparable(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(comparable);
	if (!value || typeof value !== "object") return value;
	const { cache_control: _marker, ...rest } = value as Record<string, unknown>;
	const out = Object.fromEntries(Object.entries(rest).map(([key, field]) => [key, comparable(field)]));
	const only = Array.isArray(out.content) && out.content.length === 1 ? out.content[0] as { type?: string; text?: string } : null;
	return only?.type === "text" ? { ...out, content: only.text } : out;
}
function keyed(db: DatabaseSync, value: unknown, role: string, chatId?: string): MessageKey {
	return { ref: savePart(db, value, chatId), key: createHash("sha256").update(JSON.stringify(comparable(value))).digest("base64url").slice(0, 16), role, chars: JSON.stringify(value).length };
}

/** Reads the provider's stream after the fact, with the time each line arrived. */
export function readStream(raw: [number, string][]) {
	const reply: CallReply = { text: "", thinking: "", tools: [] };
	const out: Pick<DebugCall, "firstAt" | "answerAt" | "model" | "provider" | "generation" | "finish" | "usage" | "error"> = {};
	const byIndex = new Map<number, CallReply["tools"][number]>();
	const line = (at: number, text: string) => {
		if (!text.startsWith("data:")) return;
		let event: any;
		try { event = JSON.parse(text.slice(5)); } catch { return; }
		if (!event || typeof event !== "object") return;
		out.model ??= event.model;
		out.provider ??= event.provider;
		out.generation ??= event.id;
		if (event.error) out.error = String(event.error.message ?? "The provider reported an error").slice(0, 1000);
		if (event.usage) {
			const { prompt_tokens: input = 0, completion_tokens: output = 0, cost, prompt_tokens_details: prompt, completion_tokens_details: completion } = event.usage;
			out.usage = { input, output, cached: prompt?.cached_tokens ?? 0, cacheWrite: prompt?.cache_write_tokens ?? 0, reasoning: completion?.reasoning_tokens ?? 0, ...(typeof cost === "number" && { cost }) };
		}
		for (const choice of event.choices ?? []) {
			if (choice.finish_reason) out.finish = choice.finish_reason;
			const delta = choice.delta ?? choice.message ?? {};
			const thinking = delta.reasoning ?? delta.reasoning_content ?? "";
			if (thinking || delta.content || delta.tool_calls?.length) out.firstAt ??= at;
			if (delta.content || delta.tool_calls?.length) out.answerAt ??= at;
			reply.thinking += thinking;
			reply.text += delta.content ?? "";
			for (const part of delta.tool_calls ?? []) {
				const index = part.index ?? byIndex.size;
				let tool = byIndex.get(index);
				if (!tool) byIndex.set(index, tool = { id: part.id ?? "", name: "", arguments: "" });
				tool.name += part.function?.name ?? "";
				tool.arguments += part.function?.arguments ?? "";
			}
		}
	};
	let rest = "";
	let last = 0;
	for (const [at, text] of raw) {
		const lines = (rest + text).split("\n");
		rest = lines.pop()!;
		for (const value of lines) line(at, value.trimEnd());
		last = at;
	}
	// A reply that was not streamed is one JSON document.
	line(last, rest.startsWith("{") ? "data:" + rest : rest);
	reply.tools = [...byIndex.values()];
	return { ...out, reply };
}

const validJson = (text: string) => { try { JSON.parse(text || "{}"); return true; } catch { return false; } };

function gatewayDebug(value: string | null): GatewayDebug | undefined {
	if (!value) return;
	try {
		const info = JSON.parse(Buffer.from(value, "base64url").toString()) as GatewayDebug;
		return Array.isArray(info.attempts) ? info : undefined;
	} catch { return; }
}

export interface Recorder { follow(response: Response): Response; fail(error: unknown): void }
export function recordCall(info: { id?: string; role: Role; step?: "plan"; chatId?: string; replayOf?: string; promptReplaced?: boolean }, init: RequestInit): Recorder | undefined {
	const scope = tenant.getStore();
	if (!scope?.debug || typeof init.body !== "string") return;
	const { id = randomUUID() } = info;
	const chatId = access(db => chatExists(db, info.chatId)) ? info.chatId : undefined;
	const call: DebugCall = { ...info, chatId, id, at: Date.now(), state: "running", body: {}, messages: [], toolNames: [], sent: plainHeaders(new Headers(init.headers)) };
	// Saved before the call, so one that never returns can still be read.
	store("debug-call", id, chatId, db => {
		const { messages = [], tools, ...body } = JSON.parse(init.body as string) as Body;
		call.body = body;
		call.model = typeof body.model === "string" ? body.model : undefined;
		call.messages = messages.map(message => keyed(db, message, String(message.role), chatId));
		if (tools?.length) {
			call.tools = keyed(db, tools, "tools", chatId);
			call.toolNames = tools.map(tool => String(tool.function?.name));
		}
		return call;
	});
	const raw: [number, string][] = [];
	let chars = 0;
	let finished = false;
	const finish = (state: DebugCall["state"], error?: string) => {
		if (finished) return;
		finished = true;
		call.endAt = Date.now();
		// Stream callbacks can run outside the request that started them.
		tenant.run(scope, () => store("debug-call", id, chatId, db => {
			const { reply, model, ...seen } = readStream(raw);
			Object.assign(call, seen, {
				state: state === "done" && seen.error ? "failed" : state, error: error ?? seen.error,
				model: call.gateway?.attempts.at(-1)?.model ?? model ?? call.model,
				toolCalls: reply.tools.map(tool => ({ name: tool.name, valid: validJson(tool.arguments) })), replyChars: reply.text.trim().length,
				reply: savePart(db, reply, chatId), raw: savePart(db, raw, chatId),
			});
			return call;
		}));
	};
	return {
		fail(error) { finish((error as Error)?.name === "AbortError" ? "cancelled" : "failed", error instanceof Error ? error.message.slice(0, 500) : "The call failed"); },
		follow(response) {
			call.headersAt = Date.now();
			call.status = response.status;
			call.received = plainHeaders(response.headers);
			call.gateway = gatewayDebug(response.headers.get("x-uuais-debug"));
			if (!response.body) { finish(response.ok ? "done" : "failed"); return response; }
			const reader = response.body.getReader();
			const decoder = new TextDecoder();
			const keep = (text: string) => {
				if (!text || chars > RAW_CHARS) return;
				chars += text.length;
				raw.push([Date.now(), text]);
			};
			const ended = () => /^data: ?\[DONE\]/m.test(raw.slice(-3).map(([, text]) => text).join(""));
			const body = new ReadableStream<Uint8Array>({
				async pull(controller) {
					try {
						const { done, value } = await reader.read();
						if (done) {
							finish(response.ok ? "done" : "failed", response.ok ? undefined : raw.map(([, text]) => text).join("").slice(0, 1000));
							controller.close();
							return;
						}
						keep(decoder.decode(value, { stream: true }));
						// The reader stops at the end marker and can release the key at once, so save before passing it on.
						if (response.ok && ended()) finish("done");
						controller.enqueue(value);
					} catch (error) {
						finish((error as Error)?.name === "AbortError" ? "cancelled" : "failed", "The reply stopped before its end");
						controller.error(error);
					}
				},
				async cancel(reason) {
					finish("cancelled");
					await reader.cancel(reason).catch(() => {});
				},
			}, { highWaterMark: 0 });
			return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
		},
	};
}

/** The safety check runs in the gateway. Its result and timing are all there is to see. */
export function recordSafety(chatId: string, at: number, result: Record<string, unknown> | null) {
	if (!debugMode()) return;
	const id = randomUUID();
	const call: DebugCall = { id, chatId, at, endAt: Date.now(), role: "safety", state: result ? "done" : "failed", body: {}, messages: [], toolNames: [], sent: {}, ...(result ? { result } : { error: "The safety check did not answer" }) };
	store("debug-call", id, chatId, () => call);
}

export function recordTurn(chatId: string, input: string, agent: Pick<Agent, "subscribe">) {
	if (!debugMode()) return;
	const turn: DebugTurn = { id: randomUUID(), chatId, at: Date.now(), input, tools: [] };
	agent.subscribe(event => {
		if (event.type === "tool_execution_start") turn.tools.push({ id: event.toolCallId, name: event.toolName, at: Date.now() });
		else if (event.type === "tool_execution_end") {
			const tool = turn.tools.findLast(entry => entry.id === event.toolCallId && entry.ms === undefined);
			if (!tool) return;
			tool.ms = Date.now() - tool.at;
			if (event.isError) tool.error = (event.result?.content as { text?: string }[] | undefined)?.map(part => part.text ?? "").join("\n").slice(0, 1000) || "The tool failed";
		} else if (event.type === "message_end" && event.message.role === "assistant") {
			turn.stop = event.message.stopReason;
			turn.error = event.message.errorMessage?.slice(0, 1000);
		} else if (event.type === "agent_end") {
			turn.endAt = Date.now();
			store("debug-turn", turn.id, chatId, () => turn);
		}
	});
}

// ── The session's own system prompt ─────────────────────────────────────────────

export const readPrompt = (chatId: string) => read<{ text: string }>("debug-prompt", chatId)?.text ?? null;
export function savePrompt(chatId: string, text: string | null) {
	access(db => {
		if (text === null) db.prepare("DELETE FROM records WHERE id=?").run("debug-prompt:" + chatId);
		else save(db, "debug-prompt", chatId, { text }, chatId);
	});
}

/** Puts another system prompt first in a request, whatever form the client library gave it. */
export function withPrompt(body: string, text: string) {
	const request = JSON.parse(body) as Body;
	const messages = request.messages ?? [];
	const first = messages[0];
	const system = first?.role === "system" || first?.role === "developer";
	const parts = system && Array.isArray(first!.content) ? first!.content as object[] : null;
	const content = parts ? [{ ...parts.at(-1), type: "text", text }] : text;
	request.messages = [{ role: "system", ...(system && first), content }, ...messages.slice(system ? 1 : 0)];
	return JSON.stringify(request);
}

// ── Reading ─────────────────────────────────────────────────────────────────────

/** A restart ends every call it interrupts. No call outlives its key. */
const settle = (call: DebugCall): DebugCall => call.state === "running" && Date.now() - call.at > 31 * 60_000 ? { ...call, state: "cancelled" } : call;

export function listCalls(chatId?: string): { calls: DebugCall[]; turns: DebugTurn[] } {
	return access(db => {
		const rows = <T>(kind: Kind, limit: number) => db.prepare("SELECT id FROM records WHERE kind=? AND (? IS NULL OR key_id=?) ORDER BY updated_at DESC LIMIT ?")
			.all(kind, chatId ?? null, chatId ?? null, limit).map(row => read<T>(kind, String(row.id).slice(kind.length + 1), db)!);
		return {
			calls: rows<DebugCall>("debug-call", chatId ? 500 : 200).map(settle).sort((a, b) => b.at - a.at),
			turns: chatId ? rows<DebugTurn>("debug-turn", 200).sort((a, b) => b.at - a.at) : [],
		};
	});
}

export function readCall(id: string): CallDetail | null {
	return access(() => {
		const call = read<DebugCall>("debug-call", id);
		return call && {
			call: settle(call), messages: call.messages.map(message => readPart(message.ref)), tools: readPart(call.tools?.ref),
			reply: readPart<CallReply>(call.reply), raw: readPart<[number, string][]>(call.raw),
		};
	});
}

export function* exportCalls(chatId: string) {
	const { calls: _calls, ...rest } = listCalls(chatId);
	yield `{"exportedAt":${JSON.stringify(new Date().toISOString())},"turns":${JSON.stringify(rest.turns)},"calls":[`;
	let comma = "";
	for (const id of ids("debug-call", chatId)) {
		const detail = readCall(id);
		if (detail) yield comma + JSON.stringify(detail);
		comma = ",";
	}
	yield "]}";
}
