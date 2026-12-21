import type { Server } from "node:http";
import { closeDatabases } from "./db.ts";
import { workersIdle } from "./tenant.ts";

export function drainTimeout() {
	const ms = Number(process.env.UUAIS_SHUTDOWN_MS ?? 25_000);
	if (!Number.isSafeInteger(ms) || ms < 0 || ms > 2_147_483_647) throw new Error("Invalid UUAIS_SHUTDOWN_MS");
	return ms;
}

export async function drain(server: Server, timeout: number, closeApp: () => Promise<void>) {
	// First stop admission. A request still parsing its body can start a
	// detached turn, so only check worker idleness once HTTP has drained.
	const closed = new Promise<void>(resolve => server.close(() => resolve()));
	let timer: NodeJS.Timeout | undefined;
	const deadline = new Promise<false>(resolve => {
		timer = setTimeout(() => resolve(false), timeout);
	});
	try {
		const finished = closed.then(workersIdle).then(closeApp).then(() => true);
		return await Promise.race([finished, deadline]);
	} finally {
		clearTimeout(timer);
		server.closeAllConnections();
		closeDatabases();
	}
}
