import { createServer, type ServerResponse } from "node:http";
import next from "next";
import { atlas } from "./atlas.ts";
import { checkSecrets, hosted } from "./auth.ts";
import { directory, evictIdle } from "./db.ts";
import { guarded } from "./entry.ts";
import { checkVolume, expire, sweepTemporary } from "./maintenance.ts";
import { storageQuota } from "./quota.ts";
import { drain, drainTimeout } from "./shutdown.ts";
import { gateway, refreshPolicy } from "./policy.ts";

if (!hosted()) throw new Error("Hosted entry requires UUAIS_HOSTED=1");
// Refuse a partial deployment before accepting traffic or creating user databases.
checkSecrets();
storageQuota();
gateway();
directory("users");
directory("tmp");
const port = Number(process.env.PORT ?? 3000);
const hostname = process.env.HOST ?? "0.0.0.0";
const timeout = drainTimeout();
const app = next({ dev: false, port, hostname });
await app.prepare();
const poll = () => refreshPolicy().catch(() => console.warn("Hosted policy unavailable"));
await poll();
const polling = setInterval(poll, 60_000).unref();
function maintenance() {
	try { checkVolume(); } catch { console.warn("Hosted volume check failed"); }
	try { sweepTemporary(); expire(); } catch { console.warn("Hosted maintenance failed"); }
}
maintenance();
const sweeping = setInterval(maintenance, 300_000).unref();
// Build the shared course-atlas search index once, before the first student needs it.
void atlas().catch(() => console.warn("Course data unavailable"));
const idle = setInterval(evictIdle, 60_000).unref();
const telemetry = process.env.OTEL_EXPORTER_OTLP_ENDPOINT || process.env.UUAIS_ERROR_DSN
	? (await import("./observability.ts")).startObservability() : undefined;
const handle = guarded(app.getRequestHandler());
const notifications = new Set<ServerResponse>();
let stopping = false;
const server = createServer((req, res) => {
	telemetry?.request(req.url ?? "", res);
	if (stopping) {
		res.writeHead(503, { Connection: "close" }).end();
		return;
	}
	if (req.url?.split("?")[0] === "/api/events") {
		notifications.add(res);
		res.once("close", () => notifications.delete(res));
	}
	return handle(req, res);
});
function stop() {
	if (stopping) return;
	stopping = true;
	clearInterval(polling);
	clearInterval(sweeping);
	clearInterval(idle);
	// Notification subscriptions have no natural end. Turn streams do.
	for (const res of notifications) res.destroy();
	void drain(server, timeout, async () => { await Promise.all([app.close(), telemetry?.close()]); }).then(finished => {
		if (!finished) console.warn("Hosted shutdown deadline reached");
		process.exit(0);
	}, () => {
		console.error("Hosted shutdown failed");
		process.exit(1);
	});
}
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
server.listen(port, hostname);
