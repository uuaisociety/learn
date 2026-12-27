/** Debug mode, shared by the server's recorder and the page: what one model call looks like and what stands out in it. */

export const DEBUG_DAYS = 30;
export const EFFORTS = ["minimal", "low", "medium", "high"] as const;
export type Effort = (typeof EFFORTS)[number];

/** Filled in by the gateway, the only place that sees the final request (reply header `x-uuais-debug`). */
export interface GatewayDebug {
	receivedAt: number;
	keySource?: "uuais" | "own";
	arm?: string;
	attempts: {
		model: string; startedAt: number; body: Record<string, unknown>; sent: Record<string, string>;
		headersAt?: number; status?: number; received?: Record<string, string>; error?: string;
	}[];
}

export interface CallUsage { input: number; cached: number; cacheWrite: number; output: number; reasoning: number; cost?: number }
export interface ToolRequest { id: string; name: string; arguments: string }
export interface CallReply { text: string; thinking: string; tools: ToolRequest[] }

/** A message as the list needs it: enough to compare two calls without loading them. */
export interface MessageKey { key: string; ref: string; role: string; chars: number }

export interface DebugCall {
	id: string;
	chatId?: string;
	/** Clock times are epoch milliseconds, as all clocks here run on one machine. */
	at: number;
	role: string;
	step?: "plan";
	/** The recorded call this one repeats. */
	replayOf?: string;
	/** The session's own system prompt was replaced in debug mode. */
	promptReplaced?: boolean;
	state: "running" | "done" | "cancelled" | "failed";
	/** Everything the app sent except messages and tools. */
	body: Record<string, unknown>;
	messages: MessageKey[];
	tools?: MessageKey;
	toolNames: string[];
	sent: Record<string, string>;
	status?: number;
	received?: Record<string, string>;
	gateway?: GatewayDebug;
	headersAt?: number;
	/** First thinking, text or tool token. */
	firstAt?: number;
	/** First text or tool token. */
	answerAt?: number;
	endAt?: number;
	model?: string;
	provider?: string;
	generation?: string;
	finish?: string;
	usage?: CallUsage;
	toolCalls?: { name: string; valid: boolean }[];
	replyChars?: number;
	error?: string;
	reply?: string;
	raw?: string;
	/** The safety check has a result instead of a transcript. */
	result?: Record<string, unknown>;
}

/** A turn: what started it, the tools that ran and how it ended. */
export interface DebugTurn {
	id: string; chatId: string; at: number; input: string; endAt?: number; stop?: string; error?: string;
	tools: { id: string; name: string; at: number; ms?: number; error?: string }[];
}

export interface CallDetail {
	call: DebugCall;
	/** null marks a part that is no longer stored. */
	messages: unknown[]; tools: unknown; reply: CallReply | null; raw: [at: number, text: string][] | null;
}

export interface Transcript {
	revision: string; title: string; running: boolean; messages: TranscriptMessage[]; prompt: string | null;
	versions: { id: string; at: number; label: string; messages: number }[];
}
export interface TranscriptMessage { id: string; role: string; [field: string]: unknown }

const names: Record<string, string> = { tutor: "Tutor", side: "Course chat and side questions", background: "Background", vision: "Page reading", safety: "Safety check" };
export const callName = (call: Pick<DebugCall, "role" | "step">) => call.step === "plan" ? "Lesson plan" : names[call.role] ?? call.role;

export const firstTokenMs = (call: DebugCall) => call.firstAt === undefined ? undefined : call.firstAt - call.at;
export const totalMs = (call: DebugCall) => call.endAt === undefined ? undefined : call.endAt - call.at;
/** Tokens a second from the first token to the last. */
export function speed(call: DebugCall) {
	const ms = call.firstAt !== undefined && call.endAt !== undefined ? call.endAt - call.firstAt : 0;
	return call.usage && ms >= 50 ? call.usage.output / (ms / 1000) : undefined;
}

export interface Difference { kind: "tools" | "message" | "none"; index: number; role?: string }
/** Where two requests part ways. Adding to the end is not a difference, as the provider can still reuse what came before. */
export function difference(earlier: DebugCall, later: DebugCall): Difference {
	if (earlier.tools?.key !== later.tools?.key) return { kind: "tools", index: -1 };
	for (let i = 0; i < earlier.messages.length; i++) {
		if (earlier.messages[i]!.key !== later.messages[i]?.key) return { kind: "message", index: i, role: earlier.messages[i]!.role };
	}
	return { kind: "none", index: -1 };
}

export interface Warning { title: string; text: string; /** The call to compare with. */ against?: string }

const seconds = (ms: number) => (ms / 1000).toFixed(1) + " s";
function median(values: number[]) {
	const sorted = [...values].sort((a, b) => a - b);
	const middle = sorted.length >> 1;
	return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

/** The call this one continues: the latest earlier one of the same kind, in the same session, to the same model. */
export function previousCall(call: DebugCall, all: readonly DebugCall[]) {
	return all.filter(other => other.id !== call.id && other.chatId === call.chatId && other.role === call.role && other.step === call.step &&
		other.model === call.model && !other.replayOf && other.state === "done" && other.at < call.at).sort((a, b) => b.at - a.at)[0];
}

// Providers forget a prompt after about five minutes, so a miss after a longer pause is expected.
const CACHE_MS = 5 * 60_000;
const CACHE_MIN = 2048;

export function warnings(call: DebugCall, all: readonly DebugCall[]): Warning[] {
	const out: Warning[] = [];
	const attempts = call.gateway?.attempts ?? [];
	if (call.state === "failed") out.push({ title: "The call failed.", text: call.error ?? (call.status ? `The gateway answered ${call.status}.` : "No reply arrived.") });
	if (attempts.length > 1) out.push({ title: "The first model failed.", text: `${attempts[0]!.model} ${attempts[0]!.status ? `answered ${attempts[0]!.status}` : "did not answer"}, so ${attempts.at(-1)!.model} wrote the reply.` });
	if (call.finish === "length") out.push({ title: "The reply was cut off.", text: `It reached the output limit after ${call.usage?.output ?? "all its"} tokens${call.usage?.reasoning ? `, of which ${call.usage.reasoning} were thinking` : ""}.` });
	if (call.state === "done" && call.role !== "safety" && !call.replyChars && !call.toolCalls?.length) out.push({ title: "The reply was empty.", text: call.usage?.reasoning ? "The model only produced thinking." : "The model produced no text and no tool call." });
	const invalid = call.toolCalls?.filter(tool => !tool.valid) ?? [];
	if (invalid.length) out.push({ title: "A tool call was broken.", text: `The arguments to ${invalid.map(tool => tool.name).join(", ")} are not valid JSON.` });
	const unknown = call.toolCalls?.filter(tool => !call.toolNames.includes(tool.name)) ?? [];
	if (unknown.length) out.push({ title: "The model called a tool it wasn’t given.", text: unknown.map(tool => tool.name).join(", ") });
	const first = firstTokenMs(call);
	const others = all.filter(other => other.id !== call.id && other.model === call.model && other.role === call.role).map(firstTokenMs).filter(ms => ms !== undefined);
	if (first !== undefined && others.length >= 3) {
		const usual = median(others);
		if (first > usual * 2 && first - usual > 2000) out.push({ title: "The first token was slow.", text: `${seconds(first)}, against ${seconds(usual)} normally for this model.` });
	}
	const before = previousCall(call, all);
	if (before?.usage && call.usage && !call.replayOf && call.at - (before.endAt ?? before.at) < CACHE_MS) {
		// Only what both requests share could have come from the cache.
		if (before.usage.input >= CACHE_MIN && call.usage.cached < before.usage.input * 0.5) {
			const at = difference(before, call);
			const why = at.kind === "tools" ? "The tool definitions differ from the previous call, so nothing could be reused."
				: at.kind === "message" ? `${at.index === 0 && (at.role === "system" || at.role === "developer") ? "The system prompt" : `Message ${at.index + 1} (${at.role})`} differs from the previous call, so everything after it was billed in full.`
				: before.provider !== call.provider ? `Nothing changed, but the host did: ${before.provider ?? "unknown"} before, ${call.provider ?? "unknown"} now.`
				: "Nothing changed in the request, so the provider did not reuse it.";
			out.push({ title: "Most of the prompt was not reused.", text: `${call.usage.cached} of ${call.usage.input} input tokens came from the cache. ${why}`, against: before.id });
		}
	}
	return out;
}

/** The words in a message, without the format each provider wraps them in. */
export function messageText(message: unknown): string {
	if (typeof message === "string") return message;
	const { content, tool_calls: calls } = (message ?? {}) as { content?: unknown; tool_calls?: { function?: { name?: string; arguments?: string } }[] };
	const text = typeof content === "string" ? content : Array.isArray(content) ? content.map(part => {
		const { type, text, thinking, name, arguments: args } = part as Record<string, unknown>;
		return typeof text === "string" ? text : typeof thinking === "string" ? thinking : type === "toolCall" ? `${name} ${JSON.stringify(args)}` : `[${type}]`;
	}).join("\n\n") : "";
	return [text, ...(calls ?? []).map(call => `${call.function?.name} ${call.function?.arguments}`)].filter(Boolean).join("\n\n");
}

export interface DiffLine { kind: "same" | "removed" | "added"; text: string }
/** A line-by-line comparison. Parts too long to align are shown as replaced. */
export function lineDiff(before: string, after: string): DiffLine[] {
	const a = before.split("\n"), b = after.split("\n");
	let start = 0, end = 0;
	while (start < a.length && start < b.length && a[start] === b[start]) start++;
	while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
	const line = (kind: DiffLine["kind"]) => (text: string): DiffLine => ({ kind, text });
	const left = a.slice(start, a.length - end), right = b.slice(start, b.length - end);
	const middle: DiffLine[] = [];
	if (left.length * right.length > 4_000_000) middle.push(...left.map(line("removed")), ...right.map(line("added")));
	else {
		// Longest common run of lines, filled from the end so it reads forwards.
		const width = right.length + 1;
		const longest = new Uint32Array((left.length + 1) * width);
		for (let i = left.length - 1; i >= 0; i--) for (let j = right.length - 1; j >= 0; j--)
			longest[i * width + j] = left[i] === right[j] ? longest[(i + 1) * width + j + 1]! + 1 : Math.max(longest[(i + 1) * width + j]!, longest[i * width + j + 1]!);
		let i = 0, j = 0;
		while (i < left.length || j < right.length) {
			if (i < left.length && j < right.length && left[i] === right[j]) { middle.push({ kind: "same", text: left[i]! }); i++; j++; }
			else if (j >= right.length || (i < left.length && longest[(i + 1) * width + j]! >= longest[i * width + j + 1]!)) middle.push({ kind: "removed", text: left[i++]! });
			else middle.push({ kind: "added", text: right[j++]! });
		}
	}
	return [...a.slice(0, start).map(line("same")), ...middle, ...a.slice(a.length - end).map(line("same"))];
}
