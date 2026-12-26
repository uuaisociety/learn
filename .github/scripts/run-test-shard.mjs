import { spawnSync } from "node:child_process";
import { globSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const [index, count] = process.argv.slice(2).map(Number);
if (!Number.isInteger(index) || !Number.isInteger(count) || index < 1 || index > count) {
	throw new Error("Usage: node .github/scripts/run-test-shard.mjs <index> <count>");
}
if (process.env.NODE_ENV !== "test" || !process.env.LH_DATA_DIR || !process.env.LH_AUTH_FILE) {
	throw new Error("Set NODE_ENV=test and provide scratch LH_DATA_DIR and LH_AUTH_FILE");
}

const root = fileURLToPath(new URL("../../", import.meta.url));
const timings = JSON.parse(readFileSync(new URL("./test-file-times.json", import.meta.url), "utf8"));
const files = globSync(["tests/*.test.ts", "tests/*.test.tsx"], { cwd: root });
// Globs determine coverage. Timings only affect where a file runs, including
// files added after the most recent measurement.
const estimate = file => Object.hasOwn(timings, file) ? timings[file] : 1000;
files.sort((a, b) => estimate(b) - estimate(a) || a.localeCompare(b, "en"));
const shards = Array.from({ length: count }, () => ({ files: [], duration: 0 }));
for (const file of files) {
	const shard = shards.reduce((shortest, candidate) => candidate.duration < shortest.duration ? candidate : shortest);
	shard.files.push(file);
	shard.duration += estimate(file);
}

const shard = shards[index - 1];
if (!shard.files.length) throw new Error(`Shard ${index}/${count} has no test files`);
console.log(`Shard ${index}/${count}: ${shard.files.length} of ${files.length} files`);
const result = spawnSync(process.execPath, [
	"node_modules/tsx/dist/cli.mjs", "--test",
	"--test-reporter=spec", "--test-reporter-destination=stdout",
	"--test-reporter=./.github/scripts/report-test-files.mjs", "--test-reporter-destination=stdout",
	...shard.files,
], { cwd: root, stdio: "inherit" });
if (result.error) throw result.error;
if (result.signal) throw new Error(`Test runner terminated by ${result.signal}`);
process.exitCode = result.status;
