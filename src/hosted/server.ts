import { createServer } from "node:http";
import next from "next";
import { atlas } from "./atlas.ts";
import { checkSecrets, hosted } from "./auth.ts";
import { directory } from "./db.ts";
import { guarded } from "./entry.ts";
import { expire, sweepTemporary } from "./maintenance.ts";
import { gateway, refreshPolicy } from "./policy.ts";

if (!hosted()) throw new Error("Hosted entry requires UUAIS_HOSTED=1");
// Refuse a partial deployment before accepting traffic or creating user databases.
checkSecrets();
gateway();
directory("users");
directory("tmp");
const port = Number(process.env.PORT ?? 3000);
const hostname = process.env.HOST ?? "0.0.0.0";
const app = next({ dev: false, port, hostname });
await app.prepare();
const poll = () => refreshPolicy().catch(() => console.warn("Hosted policy unavailable"));
await poll();
setInterval(poll, 60_000).unref();
function maintenance() {
	try { sweepTemporary(); expire(); } catch { console.warn("Hosted maintenance failed"); }
}
maintenance();
setInterval(maintenance, 300_000).unref();
// Build the shared course-atlas search index once, before the first student needs it.
void atlas().catch(() => console.warn("Course data unavailable"));
createServer(guarded(app.getRequestHandler())).listen(port, hostname);
