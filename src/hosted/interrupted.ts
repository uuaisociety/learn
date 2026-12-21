import type { LhMessage } from "../core/native-messages.ts";

// All Next bundles in the single app process share a generation. Only a
// different generation can recover an unfinished write-ahead submission.
const shared = globalThis as typeof globalThis & { __uuaisGeneration?: string };
export function generation() {
	return shared.__uuaisGeneration ??= crypto.randomUUID();
}

export function recoverInterrupted(messages: LhMessage[], owner?: string) {
	const last = messages.at(-1);
	if (!owner || owner === generation() || last?.role !== "user") return;
	// Stable across reads until the normal Retry save adopts this failure.
	messages.push({
		id: "interrupted_" + last.id, role: "assistant", content: [], api: "openai-completions",
		provider: "uuais", model: "tutor", timestamp: last.timestamp,
		stopReason: "error", errorMessage: "uuais_interrupted",
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
	});
}
