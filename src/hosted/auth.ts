import { createHmac, timingSafeEqual } from "node:crypto";

export const hosted = () => process.env.UUAIS_HOSTED === "1";
export const validUid = (uid: unknown): uid is string =>
	typeof uid === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(uid);

function decode(value: string) {
	const bytes = Buffer.from(value, "base64url");
	if (bytes.toString("base64url") !== value) {
		bytes.fill(0);
		throw new Error("Invalid encoding");
	}
	return bytes;
}

export function dataKey(value: string | null): Buffer | undefined {
	if (value?.length !== 43) return;
	try { return decode(value); } catch { return; }
}

function mac(input: string, caller: "GATEWAY" | "APP") {
	const key = decode(process.env[`UUAIS_${caller}_HMAC_SECRET`] ?? "");
	try {
		if (key.length < 32 || process.env.UUAIS_GATEWAY_HMAC_SECRET === process.env.UUAIS_APP_HMAC_SECRET)
			throw new Error("Invalid signing configuration");
		return createHmac("sha256", key).update(input).digest();
	} finally { key.fill(0); }
}

// Only this projection can supply the item field to the internal event.
export type FeedbackItemHash = string & { readonly __feedbackItemHash: unique symbol };
export function feedbackItemHash(chatId: string, itemId: string): FeedbackItemHash {
	return mac(chatId + "|" + itemId, "APP").toString("hex").slice(0, 32) as FeedbackItemHash;
}

export function checkSecrets() {
	mac("", "GATEWAY").fill(0);
	mac("", "APP").fill(0);
}

export function signApp(fields: Record<string, unknown>, ttl = 60) {
	const iat = Math.floor(Date.now() / 1000);
	const message = "v1." + Buffer.from(JSON.stringify({ ...fields, iat, exp: iat + ttl })).toString("base64url");
	return message + "." + mac(message, "APP").toString("base64url");
}


function verify(value: string | null, ttl: number) {
	if (!value || value.length > 4096) return;
	try {
		const [version, payload, signature, extra] = value.split(".");
		if (version !== "v1" || !payload || signature?.length !== 43 || extra !== undefined) return;
		if (!timingSafeEqual(mac("v1." + payload, "GATEWAY"), decode(signature))) return;
		const fields = JSON.parse(decode(payload).toString("utf8"));
		const { iat, exp } = fields;
		const now = Math.floor(Date.now() / 1000);
		if (!Number.isSafeInteger(iat) || !Number.isSafeInteger(exp) || exp < iat || exp - iat > ttl ||
			now > exp + 5 || iat > now + 5) return;
		return fields as Record<string, unknown>;
	} catch { return; }
}

export function identity(value: string | null) {
	const fields = verify(value, 60);
	if (fields && validUid(fields.uid) && typeof fields.sid === "string" && fields.sid && typeof fields.admin === "boolean")
		return fields.uid;
}

/** Granted by the gateway per sign-in, never by the app. Checked only for an identity that is already valid. */
export const debugGranted = (value: string | null) => verify(value, 60)?.debug === true;

export function internalAuthorized(path: string, headers: Headers) {
	if (path === "/internal/backup") {
		const token = process.env.UUAIS_BACKUP_TOKEN;
		if (!token?.trim()) return false;
		const expected = Buffer.from("Bearer " + token);
		const actual = Buffer.from(headers.get("authorization") ?? "");
		return actual.length === expected.length && timingSafeEqual(actual, expected);
	}
	return verify(headers.get("x-uuais-internal"), 60)?.path === path;
}
