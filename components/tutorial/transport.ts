/**
 * The tutorial's scripted server, in the browser. While the tour is open, the
 * page's fetch is wrapped (installTutorialFetch):
 *
 * - Requests about the tour's own sessions and the map (/api/chat for a tour
 *   chat, /api/chats/tutorial…, /api/jobs?chatId=tutorial…, /api/graph…,
 *   /api/activity/abort, /api/hosted/sessions/tutorial…) are answered here, from
 *   the script. They never leave the browser.
 * - Every other request that could change something (anything but GET and
 *   HEAD) is refused here, also without leaving the browser.
 * - Other reads (settings, the model list) go through unchanged. The sidebar's
 *   session list goes through too, with the tour's lesson added on top: its
 *   expiry countdown and Keep are answered here (no student record changes).
 * - Feedback to the gateway (POST /gw/api/feedback) goes through: it is not
 *   the student's data, and the tour cannot write anything with it.
 *
 * So the tour can call no AI, and cannot write to the student's sessions, map,
 * settings or uploads. The wire formats are the real ones the components read:
 * the chat record, the turn stream (SSE ending in [DONE]), side answers (NDJSON),
 * the graph snapshot and its pipeline status.
 */
import { newAnswerResult, newThinkingMessage, newUserMessage, sessionMarkdown, type LhMessage, type QuestionAnswerData, type SideChatThread } from "@/src/core";
import type { NotifySource } from "@/components/server-events";
import {
	assistantText, freeReplyText, LESSON_TITLE, PRACTICE_CHAT_ID, PRACTICE_REPLY, PRACTICE_TITLE, PREDICT_CALL, PROBE_CALL, SIDE_QUESTION, SIDE_QUOTE,
	sideThread, TUTORIAL_CHAT_ID, type TutorialScript,
} from "@/lib/tutorial-lesson";

export type TeachStage = "opening" | "plan" | "taught";
export type TutorialSignal =
	| { type: "answered"; call: string }
	| { type: "settled"; chatId: string }
	| { type: "side-answered" }
	| { type: "sent"; chatId: string; uploadId?: string }
	| { type: "practised" }
	| { type: "graph-grown" };

const TOUR_CHATS = new Set([TUTORIAL_CHAT_ID, PRACTICE_CHAT_ID]);
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const REFUSED = "Changes are paused while the tour is open.";

interface Turn { timer: ReturnType<typeof setTimeout>; done: Promise<void>; finish: () => void }

export interface TutorialTiming { turnMs: number; sideMs: number; extractMs: number }
export const DEFAULT_TIMING: TutorialTiming = { turnMs: 1600, sideMs: 1200, extractMs: 2200 };

export class TutorialServer {
	readonly log: string[] = [];
	readonly refused: string[] = [];
	private records = new Map<string, { title: string; kind?: "practice"; messages: LhMessage[] }>();
	private turns = new Map<string, Turn>();
	private threads: SideChatThread[] = [];
	private grown = false;
	private extracting = false;
	private serial = 0;
	private listeners = new Set<(signal: TutorialSignal) => void>();
	private connections = new Set<Map<string, Set<(data: string) => void>>>();
	teachStage: TeachStage = "opening";
	/** The lesson's row in the sidebar: five days left until Keep is pressed. */
	private readonly unkept: { pinned: boolean; expiresAt: string | null; warnAt: string | null };
	keep: { pinned: boolean; expiresAt: string | null; warnAt: string | null };

	constructor(readonly script: TutorialScript, readonly timing: TutorialTiming = DEFAULT_TIMING, now = Date.now()) {
		this.unkept = { pinned: false, expiresAt: new Date(now + 5 * 86_400_000 - 3_600_000).toISOString(), warnAt: new Date(now - 2 * 86_400_000).toISOString() };
		this.keep = this.unkept;
		this.records.set(TUTORIAL_CHAT_ID, { title: LESSON_TITLE, messages: [...script.opening] });
		this.records.set(PRACTICE_CHAT_ID, { title: PRACTICE_TITLE, kind: "practice", messages: [...script.practice] });
	}

	// ── State the tour drives directly ──

	messages(chatId: string): LhMessage[] { return [...(this.records.get(chatId)?.messages ?? [])]; }
	title(chatId: string) { return this.records.get(chatId)?.title ?? LESSON_TITLE; }
	sideThreads() { return [...this.threads]; }
	graphGrown() { return this.grown; }

	/** Put the lesson at a stage, as if the student had answered so far (Next, Back, reload). */
	setTeachStage(stage: TeachStage) {
		this.cancelTurn(TUTORIAL_CHAT_ID);
		const s = this.script;
		const messages = [...s.opening];
		if (stage !== "opening") messages.push(newAnswerResult(PROBE_CALL, "ask_user_question", s.probeAnswer) as LhMessage, ...s.plan);
		if (stage === "taught") messages.push(newAnswerResult(PREDICT_CALL, "quiz", s.predictAnswer) as LhMessage, ...s.teaching.correct);
		this.records.get(TUTORIAL_CHAT_ID)!.messages = messages;
		if (stage !== "taught") this.threads = [];
		this.teachStage = stage;
	}

	/** Ask the side question for the student (Next on the side-question step). */
	answerSideQuestion() {
		this.threads = [sideThread(SIDE_QUESTION, [SIDE_QUOTE])];
		this.notify("side-chats-changed", { chatId: TUTORIAL_CHAT_ID });
		this.signal({ type: "side-answered" });
	}

	/** Show the map after the lesson's second part was added, with the real "extracting" status first. */
	growGraph() {
		if (this.grown || this.extracting) return;
		this.extracting = true;
		this.notify("activity-changed", {});
		setTimeout(() => {
			this.extracting = false;
			this.grown = true;
			this.notify("activity-changed", {});
			this.signal({ type: "graph-grown" });
		}, this.timing.extractMs);
	}
	resetGraph() { this.grown = false; this.extracting = false; }

	/** Session export, in the app's own Markdown format. */
	markdown(chatId = TUTORIAL_CHAT_ID) {
		const record = this.records.get(chatId)!;
		return sessionMarkdown(record.messages, { title: record.title, anchors: false, learnerRecord: true });
	}

	// ── Events for the tour's own notification channel ──

	subscribe(listener: (signal: TutorialSignal) => void) { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
	private signal(signal: TutorialSignal) { for (const listener of [...this.listeners]) listener(signal); }
	/** The tour's notification channel (in place of /api/events for the tour's pages). */
	openSource(): NotifySource {
		const events = new Map<string, Set<(data: string) => void>>();
		this.connections.add(events);
		return {
			close: () => { this.connections.delete(events); },
			onOpen: () => {},
			onEvent: (name, cb) => {
				const set = events.get(name) ?? new Set();
				set.add(cb);
				events.set(name, set);
			},
		};
	}
	private notify(name: string, payload: unknown) {
		const data = JSON.stringify(payload);
		for (const events of [...this.connections]) for (const cb of [...(events.get(name) ?? [])]) cb(data);
	}

	// ── Turns ──

	private running(chatId: string) { return this.turns.has(chatId); }
	private cancelTurn(chatId: string) {
		const turn = this.turns.get(chatId);
		if (!turn) return;
		clearTimeout(turn.timer);
		this.turns.delete(chatId);
		turn.finish();
	}
	/** Run a scripted turn: the reply lands after the tutor has "thought" for a moment. */
	private runTurn(chatId: string, reply: () => LhMessage[], after?: () => void) {
		let finish!: () => void;
		const done = new Promise<void>(resolve => { finish = resolve; });
		const timer = setTimeout(() => {
			this.turns.delete(chatId);
			this.records.get(chatId)!.messages.push(...reply());
			finish();
			this.notify("turn-settled", { chatId });
			after?.();
			this.signal({ type: "settled", chatId });
		}, this.timing.turnMs);
		this.turns.set(chatId, { timer, done, finish });
		this.notify("turn-started", { chatId });
	}
	private id(prefix: string) { return `${prefix}_${++this.serial}`; }

	private accept(chatId: string, input: Record<string, unknown>): Response {
		const record = this.records.get(chatId)!;
		if (this.running(chatId)) return json({ error: "A turn is already running for this session" }, 409);
		const type = input.type;
		if (type === "answer" && typeof input.toolCallId === "string") {
			const call = input.toolCallId;
			const answer = input.answer as QuestionAnswerData;
			const tool = call === PROBE_CALL ? "ask_user_question" : call === PREDICT_CALL ? "quiz" : "quiz";
			record.messages.push({ ...newAnswerResult(call, tool, answer), id: this.id("tour_answer") } as LhMessage);
			if (call === PROBE_CALL && this.teachStage === "opening") {
				this.runTurn(chatId, () => this.script.plan, () => { this.teachStage = "plan"; });
			} else if (call === PREDICT_CALL && this.teachStage === "plan") {
				const correct = (answer as { correct?: unknown }).correct === true;
				this.runTurn(chatId, () => correct ? this.script.teaching.correct : this.script.teaching.wrong, () => { this.teachStage = "taught"; });
			} else this.runTurn(chatId, () => [assistantText(this.id("tour_reply"), freeReplyText(null))]);
			this.signal({ type: "answered", call });
			return json({ ok: true });
		}
		if (type === "text" && typeof input.text === "string") {
			const uploadId = typeof input.uploadId === "string" ? input.uploadId : undefined;
			const upload = uploadId ? this.uploads.get(uploadId) ?? null : null;
			record.messages.push({ ...newUserMessage(input.text), id: this.id("tour_user") } as LhMessage);
			this.runTurn(chatId, () => [assistantText(this.id("tour_reply"), chatId === PRACTICE_CHAT_ID ? PRACTICE_REPLY : freeReplyText(upload))]);
			this.signal({ type: "sent", chatId, ...(uploadId ? { uploadId } : {}) });
			return json({ ok: true });
		}
		if (type === "thinking" && typeof input.problemCallId === "string" && typeof input.text === "string") {
			record.messages.push({ ...newThinkingMessage(input.problemCallId, input.text), id: this.id("tour_thinking") } as LhMessage);
			this.runTurn(chatId, () => [assistantText(this.id("tour_reply"), PRACTICE_REPLY)]);
			this.signal({ type: "practised" });
			return json({ ok: true });
		}
		// Anything else (continue, retry, next…): a short scripted reply.
		this.runTurn(chatId, () => [assistantText(this.id("tour_reply"), chatId === PRACTICE_CHAT_ID ? PRACTICE_REPLY : freeReplyText(null))]);
		return json({ ok: true });
	}

	private stream(chatId: string, signal?: AbortSignal | null): Response {
		const turn = this.turns.get(chatId);
		const headers = { "content-type": "text/event-stream", "cache-control": "no-cache" };
		if (!turn) return new Response('data: {"type":"turn-settled"}\n\ndata: [DONE]\n\n', { headers });
		const encoder = new TextEncoder();
		return new Response(new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(encoder.encode('data: {"type":"agent_start"}\n\n'));
				const end = () => { try { controller.enqueue(encoder.encode("data: [DONE]\n\n")); controller.close(); } catch { /* closed */ } };
				signal?.addEventListener("abort", () => { try { controller.close(); } catch { /* closed */ } }, { once: true });
				void turn.done.then(end);
			},
		}), { headers });
	}

	// ── Side questions ──

	private sideAsk(body: Record<string, unknown>): Response {
		const question = typeof body.text === "string" && body.text.trim() ? body.text.trim() : SIDE_QUESTION;
		const quotes = Array.isArray(body.quotes) ? body.quotes.filter((q): q is string => typeof q === "string") : [];
		const requestId = typeof body.requestId === "string" ? body.requestId : undefined;
		const thread = sideThread(question, quotes, requestId);
		const answer = thread.messages.at(-1)!.text;
		const pending: SideChatThread = { ...thread, messages: thread.messages.slice(0, 1) };
		const encoder = new TextEncoder();
		const line = (value: unknown) => encoder.encode(JSON.stringify(value) + "\n");
		const timing = this.timing;
		const finish = () => {
			this.threads = [thread];
			this.notify("side-chats-changed", { chatId: TUTORIAL_CHAT_ID });
			this.signal({ type: "side-answered" });
		};
		this.threads = [pending];
		return new Response(new ReadableStream<Uint8Array>({
			async start(controller) {
				controller.enqueue(line({ type: "snapshot", thread: pending, answering: true }));
				const words = answer.split(" ");
				const steps = 6;
				for (let i = 1; i <= steps; i++) {
					await new Promise(resolve => setTimeout(resolve, timing.sideMs / steps));
					controller.enqueue(line({ type: "text", text: words.slice(0, Math.ceil(words.length * i / steps)).join(" ") }));
				}
				finish();
				controller.enqueue(line({ type: "done", thread }));
				controller.close();
			},
		}), { headers: { "content-type": "application/x-ndjson" } });
	}

	// ── Uploads (a local demonstration: the file is read here, then dropped) ──

	private uploads = new Map<string, string>();
	async upload(file: File): Promise<{ id: string; name: string }> {
		// Read it as the real route would parse it; nothing is kept but the name.
		await file.slice(0, 64 * 1024).arrayBuffer();
		await new Promise(resolve => setTimeout(resolve, 700));
		const id = `00000000-0000-4000-8000-${String(++this.serial).padStart(12, "0")}`;
		this.uploads.set(id, file.name);
		return { id, name: file.name };
	}

	/** The scripted lesson as a session-list item, marked so the sidebar opens nothing. */
	listItem() {
		const record = this.records.get(TUTORIAL_CHAT_ID)!;
		// Just used: it sorts to the top of the list, clear of the coach card.
		const at = new Date().toISOString();
		return {
			id: TUTORIAL_CHAT_ID, title: record.title, createdAt: at, updatedAt: at, kind: "teach", messageCount: record.messages.length,
			phase: "teach", pendingQuestion: false, pendingProblem: false, busy: this.running(TUTORIAL_CHAT_ID), compacting: false,
			tour: true, ...this.keep,
		};
	}

	/** The student's own list, with the lesson on top. */
	async withTourRow(response: Response): Promise<Response> {
		if (!response.ok) return response;
		const body = await response.json().catch(() => null) as { chats?: { id?: unknown }[] } | null;
		if (!body || !Array.isArray(body.chats)) return json(body ?? {}, response.status);
		return json({ ...body, chats: [this.listItem(), ...body.chats.filter(chat => chat.id !== TUTORIAL_CHAT_ID)] });
	}

	// ── The router ──

	/** Requests the tour answers itself; null for everything else. */
	owns(method: string, url: URL, body: string | null): boolean {
		const path = url.pathname;
		if (path === "/api/chat") {
			try { return TOUR_CHATS.has(String((JSON.parse(body ?? "{}") as { chatId?: unknown }).chatId)); } catch { return false; }
		}
		const chat = /^\/api\/chats\/([^/]+)/.exec(path);
		if (chat) return TOUR_CHATS.has(decodeURIComponent(chat[1]!));
		if (path === "/api/jobs") return TOUR_CHATS.has(url.searchParams.get("chatId") ?? "");
		if (/^\/api\/hosted\/sessions\/(tutorial|tutorial-practice)(\/|$)/.test(path)) return true;
		if (path === "/api/graph" || path.startsWith("/api/graph/")) return true;
		return method === "POST" && path === "/api/activity/abort";
	}

	async handle(method: string, url: URL, body: string | null, signal?: AbortSignal | null): Promise<Response> {
		const path = url.pathname;
		this.log.push(`${method} ${path}${url.search}`);
		const parse = () => { try { return JSON.parse(body ?? "{}") as Record<string, unknown>; } catch { return {}; } };
		if (path === "/api/chat" && method === "POST") {
			const { chatId, input } = parse() as { chatId: string; input?: Record<string, unknown> };
			return input ? this.accept(chatId, input) : json({ error: "Invalid request" }, 400);
		}
		if (path === "/api/jobs") return json({ jobs: [], turnInFlight: this.running(url.searchParams.get("chatId") ?? "") });
		if (path === "/api/activity/abort") {
			for (const id of TOUR_CHATS) this.cancelTurn(id);
			return json({ ok: true });
		}
		const chat = /^\/api\/chats\/([^/]+)(?:\/(.*))?$/.exec(path);
		if (chat) {
			const chatId = decodeURIComponent(chat[1]!);
			const rest = chat[2] ?? "";
			const record = this.records.get(chatId)!;
			if (!rest && method === "GET") {
				if (url.searchParams.get("view") === "stats") return json({ turns: [] });
				const at = new Date(record.messages[0]?.timestamp ?? Date.now()).toISOString();
				const count = record.messages.length;
				return json({
					id: chatId, title: record.title, createdAt: at, updatedAt: at, ...(record.kind ? { kind: record.kind } : {}),
					messages: record.messages, ...(chatId === TUTORIAL_CHAT_ID ? { sideChats: this.threads } : {}),
					turnInFlight: this.running(chatId), compacting: false,
					coverage: { totalMessages: count, coveredCount: 0, uncoveredCount: count, coveredTokens: 0, uncoveredTokens: 260 * count, running: false, lastFoldedAt: null },
				});
			}
			if (!rest && method === "PUT") {
				const title = parse().title;
				if (typeof title === "string" && title.trim()) record.title = title.trim();
				return json({ title: record.title });
			}
			if (rest === "stream") return this.stream(chatId, signal);
			if (rest === "markdown") return new Response(this.markdown(chatId), { headers: { "content-type": "text/markdown; charset=utf-8" } });
			if (rest === "steer") return json({ ok: true });
			if (rest === "dismiss" && method === "POST") {
				const input = (parse().input ?? {}) as { type?: string; toolCallId?: string; answer?: QuestionAnswerData };
				if (input.type === "dismiss" && input.toolCallId && input.answer)
					record.messages.push({ ...newAnswerResult(input.toolCallId, input.toolCallId === PROBE_CALL ? "ask_user_question" : "quiz", input.answer), id: this.id("tour_dismiss") } as LhMessage);
				this.notify("record-changed", { chatId });
				return json({ ok: true });
			}
			if (rest === "side-chats") {
				if (method === "GET") return json({ threads: this.threads, answering: {} });
				if (method === "POST") return this.sideAsk(parse());
			}
			const side = /^side-chats\/([^/]+)(\/stop)?$/.exec(rest);
			if (side) {
				const thread = this.threads.find(t => t.id === side[1]);
				if (side[2] || method !== "GET") return thread ? json(thread) : json({ ok: true });
				return thread ? new Response(JSON.stringify({ type: "done", thread }) + "\n", { headers: { "content-type": "application/x-ndjson" } }) : json({ error: "Not found" }, 404);
			}
			if (method !== "GET") return json({ ok: true });
			return json({ error: "Not found" }, 404);
		}
		if (path === `/api/hosted/sessions/${TUTORIAL_CHAT_ID}/pin` && method === "PUT") {
			this.keep = parse().pinned === true ? { pinned: true, expiresAt: null, warnAt: null } : this.unkept;
			return json(this.keep);
		}
		if (path === "/api/graph") return json(this.grown ? this.script.graph.after : this.script.graph.before);
		if (path === "/api/graph/status") return json({ runs: this.extracting ? [{ id: "tour", chatId: TUTORIAL_CHAT_ID, title: LESSON_TITLE, phase: "extracting", startedAt: Date.now() }] : [] });
		if (path === "/api/graph/costs") return json(this.script.costs);
		if (path === "/api/graph/sources" && method === "GET") return json(this.script.sources);
		if (path.startsWith("/api/graph/")) return method === "GET" ? json({ error: "Not found" }, 404) : json({ ok: true });
		return json({ error: "Not found" }, 404);
	}

	/** A refused write, recorded for the tests and never sent. */
	refuse(method: string, url: URL) {
		this.refused.push(`${method} ${url.pathname}`);
		return json({ error: REFUSED }, 403);
	}
}

async function bodyText(input: RequestInfo | URL, init?: RequestInit): Promise<string | null> {
	const body = init?.body ?? (input instanceof Request ? await input.clone().text() : null);
	if (body == null) return null;
	return typeof body === "string" ? body : null;
}

/**
 * Wrap window.fetch for the tour. Returns the function that restores it. The
 * wrapper stays safe after restore: it only answers while active.
 */
export function installTutorialFetch(server: TutorialServer, target: { fetch: typeof fetch; location?: { origin: string } } = globalThis as never) {
	const original = target.fetch;
	let active = true;
	const wrapped: typeof fetch = async (input, init) => {
		if (!active) return original.call(target, input, init);
		const url = new URL(input instanceof Request ? input.url : String(input), target.location?.origin ?? "http://localhost");
		const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
		const sameOrigin = url.origin === (target.location?.origin ?? url.origin);
		const body = method === "GET" || method === "HEAD" ? null : await bodyText(input, init);
		if (sameOrigin && server.owns(method, url, body)) return server.handle(method, url, body, init?.signal ?? (input instanceof Request ? input.signal : null));
		if (sameOrigin && method === "GET" && url.pathname === "/api/chats") return server.withTourRow(await original.call(target, input, init));
		if (sameOrigin && method === "POST" && url.pathname === "/gw/api/feedback") return original.call(target, input, init);
		if (method !== "GET" && method !== "HEAD") return server.refuse(method, url);
		return original.call(target, input, init);
	};
	target.fetch = wrapped;
	return () => {
		active = false;
		if (target.fetch === wrapped) target.fetch = original;
	};
}

/** Ask the sidebar to read its session list again (the tour's lesson comes and goes). */
export function refreshSessionList() {
	if (typeof window === "undefined") return;
	window.dispatchEvent(new CustomEvent("lh:turn-state", { detail: { id: TUTORIAL_CHAT_ID, running: false } }));
}
