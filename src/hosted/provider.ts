import { beginClassification } from "./safety.ts";
import { createProvider, type Api, type Model, type MutableModels } from "@earendil-works/pi-ai";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import type { ChatRecord } from "../core/contracts/chat.ts";
import type { LhMessage } from "../core/native-messages.ts";
import type { PiEngine } from "../agent/models.ts";
import type { InferenceReporter } from "./observability.ts";
import { signApp } from "./auth.ts";
import { read } from "./db.ts";
// Names from a leaf module: the tools themselves import the model engine.
import { courseToolLabels, materialToolLabels } from "../../lib/hosted-tool-labels.ts";
import { callGateway, gateway, policy, type Role } from "./policy.ts";
import { parkCurrent, tenant, unlocked } from "./tenant.ts";

let published: ReturnType<typeof policy>;
export function syncHostedProvider(models: MutableModels) {
	const current = policy();
	if (!current || (published === current && models.getProvider("uuais"))) return;
	const baseUrl = gateway() + "/ai/v1";
	models.setProvider(createProvider<Api>({
		id: "uuais", name: "UUAIS", baseUrl, api: openAICompletionsApi(),
		auth: { apiKey: { name: "Gateway", resolve: async () => ({ auth: { apiKey: "app" }, source: "gateway" }) } },
		models: current.allowlist.map((id): Model<"openai-completions"> => ({
			id, name: id, api: "openai-completions", provider: "uuais", baseUrl, type: "chat",
			reasoning: true, input: ["text", "image"], contextWindow: 200_000, maxTokens: 8192,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			compat: { supportsStore: false, sendSessionAffinityHeaders: true, sessionAffinityFormat: "openrouter" },
		})),
	}));
	published = current;
}

export function hostedEngine(models: MutableModels, role: Role): PiEngine {
	function select() {
		const current = policy();
		if (!current || current.killSwitch) throw new Error("Hosted inference unavailable");
		syncHostedProvider(models);
		const { id, effort } = current.models[role];
		const model = models.getModel("uuais", id);
		if (!model || !current.allowlist.includes(id)) throw new Error("Model unavailable");
		return { model, level: effort ?? "off" as const };
	}
	return {
		...select(),
		streamFn(_requested, context, options) {
			const { uid } = unlocked();
			const chatId = tenant.getStore()?.chatId ?? options?.sessionId ?? null;
			const { model, level } = select();
			// Until the session has a plan, the gateway has its planner write the reply.
			const planning = role === "tutor" && !!chatId && context.messages.some(message => "toolsAdded" in message && message.toolsAdded?.some(tool => tool.name === "plan_init")) &&
				!read<ChatRecord>("chat", chatId)?.tree;
			const auth = signApp({ uid, chatId, role, ...(planning && { step: "plan" }) }, 300);
			const report = (globalThis as typeof globalThis & { __uuaisInference?: InferenceReporter }).__uuaisInference;
			const start = Date.now();
			let status = 0;
			const stream = models.streamSimple(model, context, {
				...options, apiKey: "app", sessionId: chatId ?? undefined, reasoning: level === "off" ? undefined : level,
				headers: { "x-uuais-app-auth": auth },
				fetch: async (url, init) => {
					const target = url instanceof Request ? url.url : String(url);
					if (target !== gateway() + "/ai/v1/chat/completions") throw new Error("Unexpected inference destination");
					const response = await fetch(url, { ...init, redirect: "error", cache: "no-store" });
					status = response.status;
					if (response.status === 423) parkCurrent();
					return response;
				},
			});
			if (report) void stream.result().then(({ usage }) =>
				report(start, status, usage.input + usage.cacheRead + usage.cacheWrite, usage.output)).catch(() => {});
			return stream;
		},
	};
}

export function classify(chatId: string, messageId: string, text: string, history: readonly LhMessage[]) {
	const mode = policy()?.models.safety.mode;
	if (!mode || mode === "off") return;
	const apply = mode === "on" ? beginClassification(chatId, messageId) : undefined;
	// Only the latest three student messages go to the gateway. Never include
	// system instructions, tool results, assistant messages or image bytes.
	const recent = [text];
	for (let i = history.length - 1; i >= 0 && recent.length < 3; i--) {
		const message = history[i]!;
		if (message.role !== "user") continue;
		const value = typeof message.content === "string" ? message.content
			: message.content.map(part => part.type === "text" ? part.text : "").join("\n").trim();
		if (value) recent.unshift(value);
	}
	void callGateway("/internal/safety", { uid: unlocked().uid, chatId, text, recent })
		.then(async res => {
			if (apply) apply(await res.json());
			else await res.body?.cancel();
		}).catch(() => {});
}

// The final Agent registry is the dispatch boundary. New upstream tools
// require explicit review even if an upstream setting defaults to enabled.
const allowed = new Set([
	"probe", "recall", "probe_done", "quiz", "explain", "ask_user_question", "plan_init", "problem", "conclude",
	"list_sessions", "list_propositions", "query_sessions", "grep_sessions", "send_to_user",
	...Object.keys(courseToolLabels), ...Object.keys(materialToolLabels),
]);
export const toolAllowed = (tool: { name: string }) => allowed.has(tool.name);
