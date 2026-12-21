// Run with Node 24 and "node --import tsx src/hosted/benchmark.ts".
// For a baseline, run this same file alongside the previous revision's db.ts.
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { access, read, write } from "./db.ts";
import { lease } from "./tenant.ts";

mkdirSync("tmp", { recursive: true });
const root = mkdtempSync(join(process.cwd(), "tmp", "db-bench-"));
process.env.UUAIS_DATA_DIR = root;
const students = Array.from({ length: 32 }, (_, i) => ({ uid: "bench" + i, key: randomBytes(32) }));
function request(i: number, seed = false) {
	const { uid, key } = students[i % students.length]!;
	const scope = lease(uid, Buffer.from(key), 30_000);
	try {
		scope.run(() => {
			access(() => {}); // Node guard
			if (seed) write("settings", "0", { version: 1 });
			if (!read("settings", "0")) throw new Error("Missing fixture");
		});
	} finally { scope.release(); }
}

try {
	students.forEach((_, i) => request(i, true));
	for (let i = 0; i < 128; i++) request(i);
	const times = [];
	for (let i = 0; i < 1000; i++) {
		const start = performance.now();
		request(i);
		times.push((performance.now() - start) * 1000);
	}
	times.sort((a, b) => a - b);
	console.log("1000 requests, 32 students, guard + settings read (µs)", {
		mean: Math.round(times.reduce((a, b) => a + b) / times.length),
		p50: Math.round(times[499]!), p95: Math.round(times[949]!),
	});
} finally {
	const db = await import("./db.ts");
	if ("closeDatabases" in db) (db.closeDatabases as () => void)();
	rmSync(root, { force: true, recursive: true });
}
