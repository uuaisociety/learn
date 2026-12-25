const service = "The AI service isn't responding. Try again in a moment.";
export const tutorPaused = { code: "uuais_paused", message: "The tutor is paused right now. Try again later." } as const;
const paused = tutorPaused.message;
const generic = "Something went wrong. Try again in a moment.";
const messages = {
	[tutorPaused.code]: paused,
	uuais_model_not_allowed: paused,
	uuais_key_unavailable: "Getting your tutor ready… try again in a moment.",
	uuais_upstream_unreachable: service,
	uuais_upstream_auth: service,
	uuais_rate_limited: "Please wait a minute before sending another message.",
	uuais_too_large: "That message is too long. Try a shorter message or a smaller attachment.",
	uuais_bad_request: "We couldn't send that message. Check your message and try again.",
	uuais_quota_storage: "Your upload storage is full. Remove course materials, or delete sessions with attachments, to free space.",
	uuais_storage: "We couldn't save your work. Please try again later.",
	uuais_interrupted: "Your tutor's reply was interrupted. Retry to pick up from your question.",
	uuais_locked: "Unlock your session to continue.",
	uuais_unauthenticated: "Sign in again to continue.",
	app_unavailable: "The learning system is restarting. Try again in a moment.",
} as const;

// Pi puts provider errors in assistant.errorMessage, often with an HTTP
// prefix. Only render our own strings, even for malformed or nested bodies.
export function hostedError(raw: string) {
	const code = raw.match(/\b(uuais_[a-z_]+|app_unavailable)\b/)?.[1];
	if (code === "uuais_quota" || raw === "Allowance used") {
		const reset = raw.match(/"resetAt"\s*:\s*"(\d{4}-\d\d-\d\d[^"]*)"/)?.[1];
		const date = reset && new Date(reset);
		const when = date && Number.isFinite(date.getTime())
			? "on " + date.toLocaleDateString("en-GB", { weekday: "long", timeZone: "Europe/Stockholm" }) : "next week";
		return { message: "You've used this week's AI allowance. It resets " + when + ".", retryable: false };
	}
	const known = code && Object.hasOwn(messages, code) ? messages[code as keyof typeof messages] : undefined;
	const message = known ?? (/The selected model is unavailable\.|Hosted inference unavailable/.test(raw) ? paused
		: /^(?:Error: )?5\d\d\b|\bUND_ERR_SOCKET\b|Provider returned error|connection dropped before the turn completed/i.test(raw) ? service
		: generic);
	return { message, retryable: message !== paused && code !== "uuais_too_large" };
}

// Provider bodies may name a model. Keep only the recognized code and a
// normalized quota reset instant for the existing localized client renderer.
export function hostedErrorForWire(raw: string) {
	const code = raw.match(/\b(uuais_[a-z_]+|app_unavailable)\b/)?.[1];
	if (code === "uuais_quota" || raw === "Allowance used") {
		const reset = raw.match(/"resetAt"\s*:\s*"(\d{4}-\d\d-\d\d[^"]*)"/)?.[1];
		const date = reset && new Date(reset);
		return JSON.stringify({ code: "uuais_quota", ...(date && Number.isFinite(date.getTime()) && { resetAt: date.toISOString() }) });
	}
	if (code && Object.hasOwn(messages, code)) return code;
	const { message } = hostedError(raw);
	return message === paused ? "uuais_paused" : message === service ? "uuais_upstream_unreachable" : "uuais_internal";
}
