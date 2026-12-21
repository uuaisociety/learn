import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

const events = new EventTarget();
const stored = new Map<string, string>();
Object.assign(globalThis, { window: events });
Object.defineProperty(globalThis, "localStorage", {
	configurable: true,
	value: {
		getItem: (key: string) => stored.get(key) ?? null,
		setItem: (key: string, value: string) => stored.set(key, value),
	},
});
const { studentGraph } = await import("../components/hosted/student-graph.ts");
const owner = "uuais.mapOwner";
const shape = "uuais.mapShape";
const snapshot = { propositions: [], logicalEdges: [] };
const storageEvent = (key: string | null) => events.dispatchEvent(Object.assign(new Event("storage"), { key, newValue: null }));

afterEach(() => {
	stored.clear();
	storageEvent(null);
});

for (const change of ["sign out", "switch account", "reclaim", "clear shape", "leave page"]) {
	test(`a graph response after ${change} cannot repopulate the map`, async t => {
		stored.set(owner, "alice-hash");
		const response = Promise.withResolvers<Response>();
		t.mock.method(globalThis, "fetch", () => response.promise);
		const pending = studentGraph();
		if (change === "sign out") stored.delete(owner);
		if (change === "switch account") stored.set(owner, "bob-hash");
		if (change === "reclaim") {
			stored.delete(owner);
			storageEvent(owner);
			stored.set(owner, "alice-hash");
		}
		if (change === "clear shape") storageEvent(shape);
		if (change === "leave page") events.dispatchEvent(new Event("pagehide"));
		response.resolve(Response.json(snapshot));
		assert.equal(await pending, null);
		assert.equal(stored.has(shape), false);
	});
}

test("shares current reads, retries failures and never reuses a different owner's snapshot", async t => {
	stored.set(owner, "alice-hash");
	const fetch = t.mock.method(globalThis, "fetch", async () => Response.json(snapshot));
	fetch.mock.mockImplementationOnce(async () => new Response(null, { status: 503 }));
	assert.equal(await studentGraph(), null);
	const read = studentGraph();
	assert.equal(studentGraph(), read);
	assert.deepEqual(await read, snapshot);
	assert.deepEqual(JSON.parse(stored.get(shape)!), { v: 1, n: [], e: [] });
	stored.set(owner, "bob-hash");
	assert.deepEqual(await studentGraph(), snapshot);
	assert.equal(fetch.mock.callCount(), 3);
});

test("an unclaimed graph is usable in memory only", async t => {
	t.mock.method(globalThis, "fetch", async () => Response.json(snapshot));
	assert.deepEqual(await studentGraph(), snapshot);
	assert.equal(stored.has(shape), false);
});
