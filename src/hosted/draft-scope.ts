import { createHmac } from "node:crypto";
import { currentUid } from "./tenant.ts";

export function draftScope() {
	return createHmac("sha256", process.env.UUAIS_APP_HMAC_SECRET!).update("draft|" + currentUid()).digest("base64url");
}
