import { relative } from "node:path";

export default async function* reportTestFiles(events) {
	for await (const { type, data } of events) {
		if (type !== "test:complete" || !data.file || data.nesting !== 0 || data.line !== 1 || data.column !== 1) continue;
		const file = relative(process.cwd(), data.file);
		if (data.name === file || data.name === data.file) {
			yield `Test file: ${file} (${Math.round(data.details.duration_ms)} ms)\n`;
		}
	}
}
