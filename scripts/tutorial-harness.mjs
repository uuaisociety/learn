/** Run after npm run build:hosted. Starts the compiled hosted app with a mock
 *  gateway and a signing proxy in front of it (the browser's view of the
 *  gateway), for the tutorial's browser checks. Loopback only, disposable keys. */
import { spawn } from "node:child_process";
import { createHmac, randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempSync } from "node:fs";
import { createServer, request as httpRequest } from "node:http";
import { resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

export async function startHosted({ uid = "student" } = {}) {
	const gatewayKey = randomBytes(32);
	const dataKey = randomBytes(32);
	const role = { id: "test/tutor", effort: "medium" };
	const policy = {
		version: 1, updatedAt: new Date().toISOString(), killSwitch: false,
		models: { tutor: role, side: role, vision: role, background: role, safety: { ...role, mode: "off" } },
		allowlist: [role.id], sessions: { expireDays: 30, warnFromDay: 23 }, uploads: { maxBytes: 20000, maxPdfPages: 2 },
	};
	/** Every AI request the app sends to the gateway. */
	const ai = [];
	const gateway = createServer(async (req, res) => {
		if (req.url === "/ai/v1/chat/completions") {
			let data = "";
			for await (const chunk of req) data += chunk;
			ai.push({ at: Date.now(), body: data });
			res.writeHead(200, { "content-type": "text/event-stream" });
			for (const delta of [{ role: "assistant", content: "A real tutor reply." }, {}]) {
				const choices = [{ index: 0, delta, finish_reason: delta.role ? null : "stop" }];
				res.write("data: " + JSON.stringify({ id: "harness", model: role.id, object: "chat.completion.chunk", choices }) + "\n\n");
			}
			res.end("data: [DONE]\n\n");
		} else res.end(JSON.stringify(req.url === "/internal/policy" ? policy : {}));
	});
	const listen = async server => { server.listen(0, "127.0.0.1"); await once(server, "listening"); return server.address().port; };
	mkdirSync("tmp", { recursive: true });
	const root = mkdtempSync(resolve("tmp/tutorial-harness-"));
	const gatewayPort = await listen(gateway);
	const probe = createServer();
	const appPort = await listen(probe);
	await new Promise(r => probe.close(r));
	const child = spawn(process.execPath, ["--import", "tsx", process.env.TUTORIAL_HARNESS_ENTRY ?? "src/hosted/server.ts"], {
		stdio: ["ignore", "inherit", "inherit"],
		env: {
			...process.env, NEXT_TELEMETRY_DISABLED: "1", NODE_ENV: process.env.TUTORIAL_HARNESS_ENTRY ? "development" : "production", HOST: "127.0.0.1", PORT: String(appPort),
			LH_DATA_DIR: resolve(root, "legacy"), LH_AUTH_FILE: resolve(root, "auth.json"), TMPDIR: root,
			UUAIS_HOSTED: "1", UUAIS_DATA_DIR: root, UUAIS_GATEWAY_HMAC_SECRET: gatewayKey.toString("base64url"),
			UUAIS_APP_HMAC_SECRET: randomBytes(32).toString("base64url"),
			UUAIS_GATEWAY_INTERNAL_URL: "http://127.0.0.1:" + gatewayPort,
			UUAIS_ATLAS_DIR: resolve("plugins/course-selector/tests/fixtures/atlas"),
		},
	});
	const headers = () => {
		const iat = Math.floor(Date.now() / 1000);
		const body = "v1." + Buffer.from(JSON.stringify({ uid, sid: "harness", admin: false, iat, exp: iat + 60 })).toString("base64url");
		return { "x-uuais-identity": body + "." + createHmac("sha256", gatewayKey).update(body).digest("base64url"), "x-uuais-data-key": dataKey.toString("base64url") };
	};
	/** Every request that reached the app through the proxy: "METHOD /path". */
	const seen = [];
	const proxy = createServer((req, res) => {
		seen.push(`${req.method} ${req.url}`);
		const upstream = httpRequest({ host: "127.0.0.1", port: appPort, path: req.url, method: req.method, headers: { ...req.headers, ...headers(), host: "127.0.0.1:" + appPort } }, response => {
			res.writeHead(response.statusCode ?? 502, response.headers);
			response.pipe(res);
		});
		upstream.on("error", () => { if (!res.headersSent) res.writeHead(502); res.end(); });
		req.pipe(upstream);
	});
	const proxyPort = await listen(proxy);
	const base = "http://127.0.0.1:" + proxyPort;
	for (let i = 0; i < 300; i++) {
		if (child.exitCode !== null) throw new Error("The app did not start");
		try { const r = await fetch(base + "/api/chats"); if (r.status === 200) break; } catch { /* starting */ }
		await wait(200);
	}
	const call = async (path, body, method = body ? "POST" : "GET") => {
		const r = await fetch(base + path, { method, headers: { "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
		return { status: r.status, body: await r.text() };
	};
	return {
		base, root, uid, ai, seen, call,
		dbPath: resolve(root, "users", uid + ".db"),
		async stop() {
			child.kill("SIGTERM");
			await Promise.race([once(child, "exit"), wait(5000)]);
			proxy.close(); gateway.close();
		},
	};
}

if (import.meta.url === `file://${process.argv[1]}`) {
	const hosted = await startHosted();
	console.log("Hosted app behind the signing proxy:", hosted.base, "data:", hosted.root);
	process.on("SIGINT", async () => { await hosted.stop(); process.exit(0); });
}
