import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { UUAIS_ICON } from "../../lib/uuais-mark.ts";
import { dataKey, identity, internalAuthorized } from "./auth.ts";
import { AuthenticationError } from "./crypto.ts";
import { access } from "./db.ts";
import { internal } from "./maintenance.ts";
import { allowedApi } from "./routes.ts";
import { student } from "./student.ts";
import { lease, resume } from "./tenant.ts";

type NextHandler = (req: IncomingMessage, res: ServerResponse) => Promise<void>;
async function send(res: ServerResponse, response: Response) {
	res.statusCode = response.status;
	response.headers.forEach((value, name) => res.setHeader(name, value));
	if (!response.body) { res.end(); return; }
	await pipeline(Readable.fromWeb(response.body as import("node:stream/web").ReadableStream<Uint8Array>), res);
}

function scrubKey(req: IncomingMessage) {
	const value = req.headers["x-uuais-data-key"];
	delete req.headers["x-uuais-data-key"];
	for (let i = 0; i < req.rawHeaders.length; i += 2)
		if (req.rawHeaders[i]!.toLowerCase() === "x-uuais-data-key") req.rawHeaders[i + 1] = "";
	return typeof value === "string" ? value : null;
}

export function guarded(handle: NextHandler) {
	return async (req: IncomingMessage, res: ServerResponse) => {
		const refuse = (status: number, error: string) => send(res, Response.json({ error }, { status }));
		res.setHeader("Cache-Control", "private, no-store");
		try {
			const rawPath = (req.url ?? "").split("?")[0]!;
			const staticPath = rawPath.startsWith("/_next/static/") ? rawPath.replace(/%5[bd]/gi, "_") : rawPath;
			const method = req.method ?? "";
			// Do not retain the incoming base64 key string across an async boundary.
			const keyHeader = "x-uuais-data-key";
			const headers = new Headers();
			for (const [k, v] of Object.entries(req.headers)) if (k !== keyHeader && typeof v === "string") headers.set(k, v);
			if (rawPath.startsWith("/internal/")) {
				if (!internalAuthorized(rawPath, headers)) return await refuse(401, "unauthenticated");
				return await send(res, internal(rawPath, method));
			}
			const uid = identity(headers.get("x-uuais-identity"));
			if (!uid) return await refuse(401, "unauthenticated");
			if (!rawPath.startsWith("/") || /[\\%]|\/\/|(?:^|\/)\.{1,2}(?:\/|$)/.test(staticPath) ||
				Object.keys(req.headers).some(name =>
					/^(?:x-middleware-|x-now-route-matches$|x-matched-path$|x-nextjs-|x-next-resume-|next-resume$|next-action$)/.test(name))) return await refuse(403, "forbidden");
			const safeRead = method === "GET" || method === "HEAD";
			const asset = /^\/(?:_next\/static\/[\w./@~()[\]-]+|icon\.svg|favicon\.ico|fonts\/cmunbx\.ttf)$/.test(staticPath);
			if (asset && safeRead && !rawPath.startsWith("/api/")) {
				scrubKey(req);
				// Next's file-based metadata points to /icon.svg with a build query.
				if (rawPath === "/icon.svg" || rawPath === "/favicon.ico") {
					res.setHeader("Content-Type", "image/svg+xml");
					res.end(method === "HEAD" ? undefined : UUAIS_ICON);
					return;
				}
				// Let Next set immutable caching only on actual build assets. A
				// preset no-store suppresses its nextStaticFolder policy entirely.
				if (rawPath.startsWith("/_next/static/")) res.removeHeader("Cache-Control");
				return await handle(req, res);
			}
			const own = rawPath.startsWith("/api/hosted/");
			const page = safeRead && /^\/(?:settings|courses|tutorial|chat\/[a-zA-Z0-9_-]+)?$/.test(rawPath);
			if (!own && !page && !allowedApi(rawPath, method)) return await refuse(403, "forbidden");
			const key = dataKey(scrubKey(req));
			if (!key) return await refuse(423, "locked");
			const scope = lease(uid, key, 10 * 60_000);
			res.once("close", scope.release);
			res.once("finish", scope.release);
			await scope.run(async () => {
				try { access(() => {}); }
				catch (error) {
					scope.release();
					// Never misreport disk or schema failures as an unlock prompt.
					if (error instanceof AuthenticationError) return refuse(423, "locked");
					throw error;
				}
				resume();
				const chat = /^\/api\/chats\/([a-zA-Z0-9_-]+)(?:\/|$)/.exec(rawPath);
				if (chat && !access(db => db.prepare("SELECT 1 FROM records WHERE id=? AND kind='chat'").get("chat:" + chat[1])))
					return refuse(404, "Not found");
				if (own) {
					const abort = new AbortController();
					res.once("close", () => abort.abort());
					const request = new Request("http://app" + req.url, {
						method, headers, signal: abort.signal, ...(!safeRead && { body: Readable.toWeb(req), duplex: "half" }),
					} as RequestInit);
					return send(res, await student(request, rawPath));
				}
				// Event subscriptions only require the uid after admission.
				if (rawPath === "/api/events") scope.release();
				return handle(req, res);
			});
		} catch {
			if (res.headersSent || res.destroyed) res.destroy();
			else {
				res.setHeader("Cache-Control", "private, no-store");
				await refuse(500, "Internal error");
			}
		}
	};
}
