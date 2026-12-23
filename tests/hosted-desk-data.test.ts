import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { pickRecallAny } from "../components/hosted/recall-pick.ts";
import { deskSummary, questionSummary, sessionCourse } from "../src/hosted/desk-summary.ts";
import { outcomeTotals } from "../src/hosted/courses.ts";
import { closeDatabases, readChatIndex, write } from "../src/hosted/db.ts";
import { lease } from "../src/hosted/tenant.ts";
import { chatStore } from "../src/store/chats.ts";

const root = mkdtempSync(join(tmpdir(), "lh-hosted-desk-"));
Object.assign(process.env, { UUAIS_HOSTED: "1", UUAIS_DATA_DIR: root });
after(() => { closeDatabases(); rmSync(root, { force: true, recursive: true }); });

const question = "What stays fixed? ".repeat(40);
const quiz = (id: string, nodeId: string) => ({
	id, role: "assistant", content: [{ type: "toolCall", name: "quiz", id: "repeat",
		arguments: { nodeId, question, options: [{ label: "Sum" }, { label: "Distance" }], correctAnswer: "Sum", explanation: "Trade-off" } }],
});
const answer = (id: string, correct: boolean) => ({
	id, role: "toolResult", toolName: "quiz", toolCallId: "repeat", isError: false, details: { questionText: question, correct },
});
const tree = { nodes: ["a", "b", "c", "d"].map(id => ({ id, title: id.repeat(1000) })), edges: [], version: 1 };
const messages = [quiz("1", "a"), answer("2", false), quiz("3", "b"), answer("4", true), quiz("5", "c"), answer("6", false), quiz("7", "c")];

test("plan uses native order, grades only current and previous poses, tolerates malformed projections", () => {
	const fields = deskSummary({ tree, messages } as never);
	assert.deepEqual(fields.plan, { count: 4, currentIndex: 2, current: "c".repeat(60), next: "d".repeat(60) });
	assert.deepEqual(fields.checks, { right: 1, total: 2 });
	const revisit = deskSummary({ tree, messages: [...messages, quiz("8", "a")] } as never);
	assert.deepEqual(revisit.visitedSteps, [1, 2]);
	assert.deepEqual(deskSummary({ tree, messages: [] } as never), {});
	assert.deepEqual(deskSummary({ tree: { nodes: [null] }, messages } as never, { question: 1 }), {});
	assert.equal(deskSummary({ tree, messages: [...messages, messages[0]] } as never).checks, undefined);
	assert.equal(sessionCourse({ ref: "../bad" } as never), undefined);
	const concluded = [{ role: "assistant", id: "c", content: [{ type: "toolCall", name: "conclude", id: "end", arguments: { outcome: "solved" } }] },
		{ role: "toolResult", id: "r", toolName: "conclude", toolCallId: "end", isError: false }];
	assert.equal(deskSummary({ kind: "practice", messages: concluded } as never).concluded, true);
});

test("long prompts and plan titles still hit the sealed index, live courses are isolated", () => {
	for (const uid of ["alice", "bob"]) {
		const scope = lease(uid, randomBytes(32), 30_000);
		try {
			scope.run(() => {
				const now = new Date().toISOString();
				write("chat", "same", { id: "same", title: uid, updatedAt: now, createdAt: now, tree, messages }, { create: true });
				const first = chatStore.listChats()[0]!;
				assert.equal(first.lastQuestion?.length, 140);
				assert.equal(first.course, undefined);
				assert.equal(readChatIndex("same", () => assert.fail("cache miss"))?.summary.title, uid);
				write("courses", "0", { sessions: { same: { ref: "se/uu/1MA013", title: uid } } });
				assert.deepEqual(chatStore.listChats()[0]?.course, { code: "1MA013", title: uid });
				assert.equal(readChatIndex("same", () => assert.fail("cache miss"))?.summary.course, undefined);
			});
		} finally { scope.release(); }
	}
});

test("outcomes count only demonstrated marks in syllabus order", () => {
	const items = ["LO1", "LO2", "LO4"].map(id => ({ id, text: id }));
	assert.deepEqual(outcomeTotals(items, { LO1: { status: "needs_work" }, LO2: { status: "demonstrated" } } as never),
		{ outcomes: 3, demonstrated: 1, nextOpen: items[0], ids: ["LO1", "LO2", "LO4"] });
	assert.equal(outcomeTotals([], {})?.nextOpen, null);
	assert.equal(outcomeTotals([null] as never), undefined);
});

test("any-session recall skips unusable and already rated propositions", () => {
	const graph = { propositions: ["c", "a", "b", "d"].map(id => ({ id, name: id, createdAt: id, statement: id === "a" ? id : "Answer" })) } as never;
	assert.equal(pickRecallAny(graph, new Set())?.id, "b");
	assert.equal(pickRecallAny(graph, new Set(["b"]))?.id, "c");
	assert.equal(pickRecallAny(graph, new Set(["b", "c", "d"])), null);
});

test("the 140-character summary ends before a cut formula, including a standalone environment", () => {
	const lead = "🙂".repeat(132) + " ";
	for (const formula of [
		"$x + y + z$", "$$x + y + z$$", "`$\\lim_{x \\to 0} f(x)$`", String.raw`\(x + y + z\)`, String.raw`\[x + y + z\]`,
		String.raw`\begin{cases}x & x<0\\ y & x\ge 0\end{cases}`,
		String.raw`$f(x)=\begin{cases}x & x<0\\ y & x\ge 0\end{cases}$`,
	]) {
		assert.equal(questionSummary(lead + formula + " now?"), lead.trimEnd() + "…");
		assert.equal(questionSummary("Find " + formula), "Find " + formula);
	}
	const exact = "a".repeat(137) + "$x$";
	assert.equal(questionSummary(exact + " more"), exact);
	assert.equal(questionSummary("a".repeat(139) + "$x$"), "a".repeat(139) + "…");
	assert.equal(questionSummary("a".repeat(141)), "a".repeat(140));
});
