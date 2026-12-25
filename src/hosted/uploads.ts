import { UPLOAD_SEPARATOR } from "../../lib/hosted-upload.ts";
import { learnerImageFromBytes } from "../agent/tools/learner-image.ts";
import { MAX_LEARNER_IMAGE_BYTES } from "../agent/tools/learner-image-dimensions.ts";
import type { ChatRecord } from "../core/contracts.ts";
import { read } from "./db.ts";
import { policy } from "./policy.ts";

// A typed submission can also carry inline images on the normal chat, steering
// and answer routes. Apply the same decode, dimension and re-encoding rules.
export async function hostedImage(bytes: Uint8Array, signal?: AbortSignal) {
	const limits = policy()?.uploads;
	if (!limits || bytes.byteLength > Math.min(limits.maxBytes, MAX_LEARNER_IMAGE_BYTES))
		throw new Error("Image outside policy limits");
	return learnerImageFromBytes(bytes, "upload", signal ?? AbortSignal.timeout(90_000));
}

type Upload = { chatId: string; name: string } & ({ markdown: string; pages?: number } | { snapshotId: string });

// The normal chat parser still validates the resulting input. Never trust a
// client path, claimed mime type or snapshot id to resolve an uploaded file.
export function attachUpload(chatId: string, input: unknown) {
	if (!input || typeof input !== "object" || !("uploadId" in input)) return null;
	const { uploadId } = input;
	if (!("type" in input) || input.type !== "text" || !("text" in input) || typeof input.text !== "string"
		|| typeof uploadId !== "string" || !/^[a-f0-9-]{36}$/.test(uploadId) || "images" in input) return null;
	const entry = read<Upload>("upload", uploadId);
	if (!entry || entry.chatId !== chatId || "reading" in entry) return null;
	if ("markdown" in entry) {
		const text = input.text + UPLOAD_SEPARATOR + JSON.stringify(entry.markdown);
		return { type: "text", text, lhUpload: { name: entry.name, pages: entry.pages } };
	}
	const image = read<ChatRecord>("chat", chatId)?.imageSnapshots?.[entry.snapshotId];
	if (!image) return null;
	return { type: "text", text: input.text, images: [{ type: "image", data: image.data, mimeType: image.mimeType }] };
}
