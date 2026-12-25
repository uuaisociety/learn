// SQLite's extended result codes carry the primary result in the low byte.
function errorCode(error: unknown) {
	const { code, errcode } = (error ?? {}) as { code?: unknown; errcode?: unknown };
	if (code === "ERR_SQLITE_ERROR" && typeof errcode === "number" && Number.isSafeInteger(errcode)) {
		if (errcode === 778) return "SQLITE_IOERR_WRITE";
		if (errcode === 4874) return "SQLITE_IOERR_SHMSIZE";
		return "SQLITE_" + (errcode & 255);
	}
	switch (code) {
		case "ENOSPC": case "EDQUOT": case "EROFS": case "EACCES": case "EPERM":
		case "SQLITE_READONLY": case "SQLITE_FULL": case "SQLITE_IOERR": case "ERR_SQLITE_ERROR":
		case "ERR_STREAM_PREMATURE_CLOSE": case "ECONNRESET": case "ENOENT": case "EMFILE":
			return code;
		default: return "UNKNOWN";
	}
}

export function storageFailure(error: unknown) {
	return ["ENOSPC", "EDQUOT", "EROFS", "EACCES", "EPERM", "SQLITE_READONLY", "SQLITE_FULL",
		"SQLITE_8", "SQLITE_IOERR", "SQLITE_10", "SQLITE_13", "SQLITE_14", "SQLITE_IOERR_WRITE", "SQLITE_IOERR_SHMSIZE"].includes(errorCode(error));
}

// Neither raw paths (including ids) nor exception fields are safe log strings.
export function route(path: string) {
	const match = /^\/(api\/(?:hosted\/(?:sessions|courses|materials|export|feedback)|chats|chat|events|models|settings|themes|activity|jobs|graph)|internal\/(?:users|health|stats|backup)|chat|settings|tutorial|courses|_next)(?:\/|$)/.exec(path);
	return match ? "/" + match[1] : path === "/" ? "/" : "other";
}

export function failureInfo(error: unknown) {
	const type = error instanceof TypeError ? "TypeError" : error instanceof RangeError ? "RangeError"
		: error instanceof SyntaxError ? "SyntaxError" : error instanceof Error ? "Error" : "Unknown";
	return { class: type, code: errorCode(error), storage: storageFailure(error) };
}

export function reportFailure(path: string, info: ReturnType<typeof failureInfo>) {
	console.error("Hosted request failed", { route: route(path), class: info.class, code: info.code });
	return info.storage
		? { code: "uuais_storage", message: "We can't save right now. Please try again later." }
		: { code: "uuais_internal", message: "Something went wrong. Please try again." };
}

export class StorageQuotaExceeded extends Error {}

export function quotaResponse() {
	return Response.json({ error: {
		code: "uuais_quota_storage", message: "Your upload storage is full. Remove course materials, or delete sessions with attachments, to free space.",
	} }, { status: 413 });
}

// Next's compression middleware can commit a bare 500 before the Node
// entry's end hook runs. Return a complete response while we have the cause.
export function hostedStorageResponse(path: "/api/chat" | "/api/chats", error: unknown) {
	if (process.env.UUAIS_HOSTED !== "1") return;
	if (error instanceof StorageQuotaExceeded) return quotaResponse();
	if (!storageFailure(error)) return;
	return Response.json({ error: reportFailure(path, failureInfo(error)) }, { status: 500 });
}
