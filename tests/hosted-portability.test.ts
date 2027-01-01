import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { unzipSync } from "fflate";
import { newUserMessage } from "../src/core/native-messages.ts";

test("the exported desktop data opens with unmodified desktop chat and graph readers", async t => {
	const root = mkdtempSync(join(tmpdir(), "portable-"));
	Object.assign(process.env, { UUAIS_HOSTED: "1", UUAIS_DATA_DIR: root, LH_DATA_DIR: join(root, "legacy") });
	const { lease } = await import("../src/hosted/tenant.ts");
	const { closeDatabases, write } = await import("../src/hosted/db.ts");
	const { student } = await import("../src/hosted/student.ts");
	const { chatStore } = await import("../src/store/chats.ts");
	const scope = lease("alice", randomBytes(32), 30_000);
	t.after(() => {
		scope.release();
		closeDatabases();
		rmSync(root, { recursive: true, force: true });
	});
	const expected = await scope.run(async () => {
		const { id: chatId, createdAt } = chatStore.createChat("A lesson", "practice");
		const question = newUserMessage("Why?");
		chatStore.saveMessages(chatId, [question]);
		const provenance = [{ chatId, messageId: question.id }];
		const graph = {
			nodes: ["a", "b"].map(id => ({ id, name: id, statement: "Line 1\nLine 2", aliases: [], provenance, createdAt })),
			chains: [{ id: "c", premises: ["a"], conclusion: "b", createdAt, provenance }],
			coverage: [{ chatId, fp: "fingerprint", tokens: 9, foldedAt: createdAt }],
			checkpoints: [{ chatId, foldedAt: createdAt }],
			positions: { a: { x: 2, y: 3 } },
			sources: [{ id: "s", filePath: "notes", importedAt: createdAt }],
			organization: { version: 1, folders: [], placements: { [chatId]: { folderId: null } } },
		};
		for (const [name, value] of Object.entries(graph)) write("graph", name, value);
		const response = await student(new Request("http://app/api/hosted/export"), "/api/hosted/export");
		const archive = unzipSync(new Uint8Array(await response.arrayBuffer()));
		for (const [name, bytes] of Object.entries(archive)) {
			if (!name.startsWith("desktop/data/")) continue;
			assert.ok(!name.includes(".."));
			const file = join(root, name);
			mkdirSync(dirname(file), { recursive: true });
			writeFileSync(file, bytes);
		}
		return { chat: chatStore.getChat(chatId)!, ...graph };
	});
	// Store adapters and LH_DATA_DIR are selected on module load.
	const desktop = execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
		import { chatStore } from "./src/store/chats.ts";
		import { graphStore as graph } from "./src/store/graph.ts";
		import { graphCoverage } from "./src/store/coverage.ts";
		import { sourceOrganizationStore } from "./src/store/source-organization.ts";
		console.log(JSON.stringify({
			chat: chatStore.getChat(process.argv[1]), nodes: graph.readNodes(), chains: graph.readChains(),
			coverage: graphCoverage.read(), checkpoints: graph.readCheckpoints(), positions: graph.readPositions(),
			sources: graph.readSources(), organization: sourceOrganizationStore.read(),
		}));
	`, expected.chat.id], { encoding: "utf8", env: { ...process.env, UUAIS_HOSTED: "", LH_DATA_DIR: join(root, "desktop/data") } });
	assert.deepEqual(JSON.parse(desktop), expected);
});
