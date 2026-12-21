import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

export function seal(key: Buffer, aad: string, bytes: Buffer) {
	const nonce = randomBytes(12);
	const cipher = createCipheriv("aes-256-gcm", key, nonce);
	cipher.setAAD(Buffer.from(aad));
	return Buffer.concat([Buffer.of(1), nonce, cipher.update(bytes), cipher.final(), cipher.getAuthTag()]);
}

export class AuthenticationError extends Error {}

export function open(key: Buffer, aad: string, blob: Uint8Array) {
	if (blob[0] !== 1 || blob.length < 29) throw new Error("Invalid sealed value");
	const cipher = createDecipheriv("aes-256-gcm", key, blob.subarray(1, 13));
	cipher.setAAD(Buffer.from(aad));
	cipher.setAuthTag(blob.subarray(-16));
	const clear = cipher.update(blob.subarray(13, -16));
	try { cipher.final(); return clear; }
	catch { clear.fill(0); throw new AuthenticationError("Invalid authentication tag"); }
}
