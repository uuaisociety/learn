import assert from "node:assert/strict";
import { test } from "node:test";
import { parseHTML } from "linkedom";
import { shapeFromGraph } from "../components/hosted/map-shape.ts";
import { pickRecall, replyStarted } from "../components/hosted/recall-pick.ts";
import { paintBoot } from "../components/hosted/boot/paint.ts";
import { BOOT_SCRIPT } from "../components/hosted/boot/boot-screen.tsx";
import type { GraphNode } from "../src/core/index.ts";

const node = (id: string, name: string, statement: string, createdAt: string, chatId = "chat_a"): GraphNode =>
	({ id, name, statement, aliases: [], createdAt, provenance: [{ chatId, messageId: "" }] });

function graph(count: number, prefix = "n_") {
	const propositions = Array.from({ length: count }, (_, i) => node(`${prefix}${i}`, `Secret name ${i}`, `Secret statement ${i}`, `2026-01-${String((i % 28) + 1).padStart(2, "0")}T00:00:00Z`));
	const positions = Object.fromEntries(propositions.map((p, i) => [p.id, { x: Math.cos(i) * (100 + i), y: Math.sin(i) * (80 + i) }]));
	const logicalEdges = propositions.slice(1).map((p, i) => ({ from: propositions[i]!.id, to: p.id }));
	return { propositions, positions, logicalEdges };
}

test("the cached map shape holds only anonymous coordinates and edge index pairs", () => {
	const g = graph(10);
	const shape = shapeFromGraph(g);
	assert.deepEqual(Object.keys(shape).sort(), ["e", "n", "v"]);
	assert.equal(shape.v, 1);
	assert.equal(shape.n.length, 20);
	assert.ok(shape.n.every(c => typeof c === "number" && c >= -1 && c <= 1 && Math.round(c * 1000) / 1000 === c));
	assert.ok(shape.e.every(i => Number.isInteger(i) && i >= 0 && i < 10));
	const json = JSON.stringify(shape);
	for (const p of g.propositions) {
		assert.ok(!json.includes(p.id), "no node id");
		assert.ok(!json.includes("Secret"), "no label or statement");
	}
	// Index order comes from position only: renaming every id changes nothing.
	assert.deepEqual(shapeFromGraph(graph(10, "x_")), shape);
});

test("the shape is capped and empty without a layout", () => {
	const big = shapeFromGraph(graph(200));
	assert.equal(big.n.length, 64 * 2);
	assert.ok(big.e.length <= 128 * 2);
	assert.deepEqual(shapeFromGraph({ ...graph(10), positions: undefined }), { v: 1, n: [], e: [] });
});

function stage(stored: string | null) {
	const dom = parseHTML("<html><body><div id='root'><svg></svg><div class='uuais-boot-live'></div></div></body></html>");
	const storage = new Map<string, string>(stored === null ? [] : [["uuais.mapShape", stored]]);
	Object.assign(globalThis, { window: Object.assign(dom.window, { innerWidth: 1200, innerHeight: 800, localStorage: { getItem: (k: string) => storage.get(k) ?? null } }), document: dom.document });
	const root = dom.document.getElementById("root") as unknown as HTMLElement;
	return { root, result: paintBoot(root, { elapsed: 0, lite: false }) };
}

test("the boot painter draws a valid cached shape and refuses anything else", () => {
	const shape = shapeFromGraph(graph(12));
	const ok = stage(JSON.stringify(shape));
	assert.equal(ok.result.starter, false);
	assert.equal(ok.root.querySelectorAll("circle").length, 12);
	assert.ok(ok.result.total > 1 && ok.result.total < 3, "assembly lasts about 1–3 s");
	for (const bad of [
		null,
		"not json",
		JSON.stringify({ ...shape, labels: ["x"] }),
		JSON.stringify({ ...shape, v: 2 }),
		JSON.stringify({ ...shape, n: shape.n.map((c, i) => (i === 0 ? "0.5" : c)) }),
		JSON.stringify({ ...shape, n: shape.n.map((c, i) => (i === 0 ? 3 : c)) }),
		JSON.stringify({ ...shape, e: [0, 99] }),
	]) {
		const fallback = stage(bad);
		assert.equal(fallback.result.starter, true, `starter for ${bad}`);
		assert.equal(fallback.root.querySelectorAll("circle").length, 13);
	}
});

test("signals keep the map alive after it has assembled, capped, and an unconnected map falls back", () => {
	const dots = (root: HTMLElement) => [...root.querySelectorAll<HTMLElement>(".uuais-boot-live i")];
	const starter = stage(null);
	assert.equal(dots(starter.root).length, 15, "one per starter connection");
	assert.ok(!starter.root.classList.contains("is-still"));
	assert.equal(new Set(dots(starter.root).map(d => d.style.getPropertyValue("--d"))).size, 15, "never in step");
	const big = stage(JSON.stringify(shapeFromGraph(graph(200))));
	assert.equal(dots(big.root).length, 16);
	const lonely = stage(JSON.stringify({ ...shapeFromGraph(graph(12)), e: [] }));
	assert.equal(dots(lonely.root).length, 0);
	assert.ok(lonely.root.classList.contains("is-still"));
});

test("the pre-paint boot script is valid standalone JavaScript", () => {
	assert.doesNotThrow(() => new Function(BOOT_SCRIPT));
	assert.ok(!/require\(|import\s/.test(BOOT_SCRIPT));
});

test("recall picks a prerequisite of this session first, oldest first, never twice", () => {
	const inSession = node("n_s", "Chain rule", "The derivative of f(g(x)) is f'(g(x))·g'(x).", "2026-03-01T00:00:00Z", "chat_a");
	const older = node("n_p1", "Derivative", "A derivative measures instantaneous rate of change.", "2026-01-01T00:00:00Z", "chat_b");
	const newer = node("n_p2", "Composition", "f∘g applies g first, then f.", "2026-02-01T00:00:00Z", "chat_b");
	const unrelated = node("n_u", "Bayes", "P(A|B)·P(B) = P(B|A)·P(A).", "2025-01-01T00:00:00Z", "chat_c");
	const g = {
		propositions: [inSession, newer, older, unrelated],
		chains: [{ id: "arg_1", premises: [newer.id, older.id], conclusion: inSession.id, provenance: [], createdAt: "" }],
		nodeSessions: { [inSession.id]: ["chat_a"], [older.id]: ["chat_b"], [newer.id]: ["chat_b"], [unrelated.id]: ["chat_c"] },
	};
	assert.deepEqual(pickRecall(g, "chat_a", new Set()), { id: older.id, cue: "Derivative", answer: older.statement });
	assert.equal(pickRecall(g, "chat_a", new Set([older.id]))?.id, newer.id);
	assert.equal(pickRecall(g, "chat_a", new Set([older.id, newer.id]))?.id, inSession.id);
	assert.equal(pickRecall(g, "chat_a", new Set([older.id, newer.id, inSession.id])), null);
	// Nothing from this session yet: not relevant, so no card.
	assert.equal(pickRecall(g, "chat_new", new Set()), null);
});

test("the wait lasts through the tutor's reasoning and ends at the first visible reply", () => {
	const user = { role: "user", parts: [{ type: "text", text: "Why?" }] };
	assert.equal(replyStarted([user]), false);
	assert.equal(replyStarted([user, { role: "assistant", parts: [{ type: "step-start" }, { type: "reasoning", text: "Let me think" }, { type: "text", text: " " }] }]), false);
	assert.equal(replyStarted([user, { role: "assistant", parts: [{ type: "reasoning", text: "…" }, { type: "text", text: "Close, but" }] }]), true);
	assert.equal(replyStarted([user, { role: "assistant", parts: [{ type: "tool-quiz" }] }]), true);
});
