import { z } from "zod";
import type { ItemRating, questionFormat, QuizMetric } from "../../lib/hosted-feedback.ts";
import type { UserSettings } from "../core/settings.ts";
import { signApp, type FeedbackItemHash } from "./auth.ts";

const role = z.object({
	id: z.string().min(1), fallback: z.string().min(1).optional(),
	effort: z.enum(["off", "minimal", "low", "medium", "high", "xhigh", "max"]).optional(),
});
const schema = z.object({
	version: z.number().int().positive(), updatedAt: z.string(), killSwitch: z.boolean(),
	models: z.object({ tutor: role, side: role, background: role, vision: role,
		safety: role.extend({ mode: z.enum(["off","shadow","on"]) }) }),
	allowlist: z.array(z.string().min(1)).nonempty(),
	sessions: z.object({ expireDays: z.number().int().positive().max(36500), warnFromDay: z.number().int().nonnegative() }),
	uploads: z.object({ maxBytes: z.number().int().positive(), maxPdfPages: z.number().int().positive() }),
});
export type Policy = z.infer<typeof schema>;
export type Role = keyof Policy["models"];
// The custom server and Next bundles must share both freshness and in-flight work.
const shared = globalThis as typeof globalThis & {
	__uuaisPolicy?: Policy;
	__uuaisPolicyFetchedAt?: number;
	__uuaisPolicyAttemptAt?: number;
	__uuaisPolicyFetch?: Promise<Policy>;
};
const maxAge = 60_000;

export function policy() {
	// Synchronous background readers keep the last good value. Avoid starting
	// another fetch on every record/metric in a batch after a gateway failure.
	if (!shared.__uuaisPolicyFetch && shared.__uuaisPolicyAttemptAt !== undefined &&
		Date.now() - shared.__uuaisPolicyAttemptAt >= maxAge)
		void ensurePolicy();
	return shared.__uuaisPolicy;
}

export function gateway() {
	const url = new URL(process.env.UUAIS_GATEWAY_INTERNAL_URL ?? "");
	if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.pathname !== "/" || url.search || url.hash)
		throw new Error("Invalid gateway origin");
	return url.origin;
}

export async function callGateway(path: "/internal/policy" | "/internal/events" | "/internal/lesson-feedback" | "/internal/safety" | "/internal/debug/models" | "/internal/debug/exclude", body?: unknown) {
	const res = await fetch(gateway() + path, {
		method: body ? "POST" : "GET", signal: AbortSignal.timeout(10_000), redirect: "error", cache: "no-store",
		headers: { "content-type": "application/json", "x-uuais-internal": signApp({ path }) },
		body: body ? JSON.stringify(body) : undefined,
	});
	if (!res.ok) throw new Error("Gateway request failed");
	return res;
}

async function fetchPolicy() {
	const next = schema.parse(await (await callGateway("/internal/policy")).json());
	for (const { id, fallback } of [next.models.tutor, next.models.side, next.models.background, next.models.vision]) {
		if (!next.allowlist.includes(id) || (fallback && !next.allowlist.includes(fallback))) throw new Error("Invalid policy model");
	}
	shared.__uuaisPolicy = next;
	shared.__uuaisPolicyFetchedAt = Date.now();
	return next;
}

export function refreshPolicy() {
	return shared.__uuaisPolicyFetch ??= fetchPolicy().finally(() => {
		shared.__uuaisPolicyAttemptAt = Date.now();
		delete shared.__uuaisPolicyFetch;
	});
}

export async function ensurePolicy() {
	if (Date.now() - (shared.__uuaisPolicyFetchedAt ?? -Infinity) < maxAge) return;
	try { await refreshPolicy(); }
	catch { console.warn("Hosted policy unavailable"); }
}

type MetricArgs =
	| [type: "export", uid: string]
	| [type: "session_started" | "session_expired" | "upload_parsed", uid: string, chatId: string]
	| [type: "session_ended", uid: string, chatId: string, meta?: { nodes_completed: number }]
	| [type: "side_question" | "session_resumed", uid: string, chatId: string, meta: Record<string, never>]
	| [type: "quiz_answered", uid: string, chatId: string, meta: QuizMetric]
	| [type: "question_answered", uid: string, chatId: string, meta: { format: NonNullable<ReturnType<typeof questionFormat>> }]
	| [type: "rating", uid: string, chatId: string, meta: ItemRating & { item: FeedbackItemHash }];

export function metric(...[type, uid, chatId, meta]: MetricArgs) {
	if (!policy()) return;
	// contracts §10: raw ids over the authenticated internal channel; the gateway hashes them with
	// its metrics secret so events join its AI-call records. No content is ever sent.
	void callGateway("/internal/events", { type, uid, ts: new Date().toISOString(),
		...(chatId && { chatId }), ...(meta && { meta }) }).then(res => res.body?.cancel()).catch(() => {});
}

export interface LessonExcerpt { question: string; answer: string; reply: string }

/** The only call that carries learner content out of the session, and only what the student typed or ticked. */
export function sendLessonFeedback(uid: string, chatId: string, lesson: { value: "up" | "down"; note?: string; excerpt?: LessonExcerpt }) {
	void callGateway("/internal/lesson-feedback", { uid, chatId, ...lesson })
		.then(res => res.body?.cancel()).catch(() => console.warn("Lesson feedback was not delivered"));
}

// Keep the student's delta independent from the gateway's current settings.
export function preferences({ version, appearance, general, graph }: UserSettings): UserSettings {
	return { version, appearance, general, graph: graph && { rendering: graph.rendering } };
}

export function applyPolicy(settings: UserSettings | null): UserSettings {
	const p = policy();
	const slot = (name: Role) => p && { model: { provider: "uuais", id: p.models[name].id }, thinkingLevel: p.models[name].effort };
	return {
		...preferences(settings ?? { version: 1 }),
		models: { strong: slot("tutor"), cheap: slot("background"), vision: slot("vision") },
		agent: { models: { sideQuestion: slot("side") }, prompts: {}, fileAccess: { restricted: true, folders: [] },
			tools: { research: false, demo: false, visual: false, pdf: false, show_image: false } },
	};
}
