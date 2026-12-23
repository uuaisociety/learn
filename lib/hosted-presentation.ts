import { hostedErrorForWire } from "./hosted-errors.ts";

// Only at the student boundary. Never rewrite the native history used for
// inference, cost accounting or retries. Keep required message/usage fields
// structurally valid for desktop readers of student exports.
function studentField(this: Record<string, unknown>, key: string, value: unknown) {
	if (this.role === "assistant" && (key === "responseModel" || key === "responseId" ||
		key === "diagnostics" || key === "providerThinkingLevel" || key === "thinkingLevel")) return undefined;
	if (key === "thinkingLevel" && "model" in this) return undefined;
	if (key === "model") {
		if (this.provider === "synthetic" && value === "synthetic-conclude") return value;
		if ("firstKeptMessageId" in this) return undefined;
		if (typeof value === "string" && this.role === "assistant") return "tutor";
		if (typeof value === "string" && "steps" in this) return "uuais:tutor";
		if (value && typeof value === "object" && "provider" in value && "id" in value)
			return { provider: "uuais", id: "tutor" };
	}
	if (typeof value === "string" && (
		(key === "errorMessage" && this.role === "assistant") ||
		(key === "error" && (this.role === "assistant" || "toolCallId" in this && "status" in this)) ||
		key === "turnError" || key === "errorText"
	)) return hostedErrorForWire(value);
	return value;
}

export function studentStringify(value: unknown): string {
	return JSON.stringify(value, process.env.UUAIS_HOSTED === "1" ? studentField : undefined);
}

export function studentJson(value: unknown) {
	if (process.env.UUAIS_HOSTED !== "1") return Response.json(value);
	return new Response(studentStringify(value), { headers: { "content-type": "application/json" } });
}
