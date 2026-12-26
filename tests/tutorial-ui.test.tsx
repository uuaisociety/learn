/** The hosted tutorial (plan §8.1 item 5), end to end in the DOM: the real
 *  session, dock, plan, map, practice and session controls driven through every
 *  step by the scripted transport. Requests that get past the transport land in
 *  a spy "network" in front of the real hosted handlers and a sealed student
 *  database, so the tests can prove that no AI call and no student write happens. */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";

const root = mkdtempSync(join(tmpdir(), "lh-tutorial-ui-"));
Object.assign(process.env, {
	UUAIS_HOSTED: "1", LH_HOSTED: "1", LH_UUAIS_UI: "1", UUAIS_DATA_DIR: join(root, "volume"),
	UUAIS_ATLAS_DIR: join(import.meta.dirname, "..", "plugins", "course-selector", "tests", "fixtures", "atlas"),
	LH_DATA_DIR: join(root, "legacy"), LH_AUTH_FILE: join(root, "auth.json"),
});
(globalThis as { __uuaisPolicy?: unknown }).__uuaisPolicy = {
	version: 1, updatedAt: new Date().toISOString(), killSwitch: false,
	models: { tutor: { id: "t" }, side: { id: "t" }, background: { id: "t" }, vision: { id: "t" }, safety: { id: "t", mode: "off" } },
	allowlist: ["t"], sessions: { expireDays: 30, warnFromDay: 23 }, uploads: { maxBytes: 4096, maxPdfPages: 1 },
};

const { mountPluginChrome } = await import("./helpers/plugin-chrome.tsx");
const { lease } = await import("../src/hosted/tenant.ts");
const { access } = await import("../src/hosted/db.ts");
const { coursesRequest } = await import("../src/hosted/courses.ts");
const { atlas } = await import("../src/hosted/atlas.ts");
const { stores } = await import("../src/server/index.ts");
const chatsRoute = await import("../app/api/chats/route.ts");
const { buildTutorialScript } = await import("../src/hosted/tutorial-script.ts");
const { TutorialScreen, TOUR_STEPS, TOUR_STEP_KEY } = await import("../components/tutorial/tutorial.tsx");
const { TutorialServer, installTutorialFetch } = await import("../components/tutorial/transport.ts");
const { TUTORIAL_CHAT_ID } = await import("../lib/tutorial-lesson.ts");
const { countdownDays } = await import("../components/hosted-session-controls.tsx");

after(() => rmSync(root, { recursive: true, force: true }));

const key = randomBytes(32);
function as<T>(fn: () => T) {
	const scope = lease("student", Buffer.from(key), 30_000);
	return scope.run(async () => { try { return await fn(); } finally { scope.release(); } });
}
/** The student's sealed records: kind, id and last change of every row. */
const records = () => as(() => access(db => db.prepare("SELECT kind, id, updated_at, last_activity_at FROM records ORDER BY id").all()));

const model = { provider: "uuais", id: "t", name: "Tutor", input: ["text", "image"], reasoning: false, supportedLevels: ["off"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 200000, maxTokens: 8192 };
/** Everything that reached "the network" (past the tour's transport). */
let network: string[] = [];
const spy: typeof fetch = async (input, init) => {
	const url = new URL(String(input instanceof Request ? input.url : input), "http://fixture");
	const method = (init?.method ?? "GET").toUpperCase();
	network.push(`${method} ${url.pathname}`);
	const path = url.pathname;
	if (path === "/api/models") return Response.json({ providers: [{ id: "uuais", keyPresent: true }], models: [model], slots: Object.fromEntries(["strong", "cheap", "vision"].map(slot => [slot, { model: { provider: "uuais", id: "t" } }])) });
	if (path === "/api/settings") return Response.json({});
	if (path === "/api/chats" && method === "GET") return as(() => chatsRoute.GET());
	if (path === "/api/chats" && method === "POST") return as(() => chatsRoute.POST(new Request("http://app/api/chats", { method, body: init?.body ?? null })));
	const courses = /^\/api\/hosted\/courses\/(\w+)$/.exec(path);
	if (courses) return as(() => coursesRequest(new Request("http://app" + path, init), courses[1]!));
	return Response.json({ error: "Not found" }, { status: 404 });
};

// The map notices a finished extraction only after its 250 ms status debounce.
const fast = { turnMs: 20, sideMs: 20, extractMs: 400 };
const stored = new Map<string, string>();
function seedLayouts() {
	const views = ["tutorial", "tutorial-practice", "chat_real"].map(id => ({
		key: ["session", id], layout: { entries: [], active: null, recent: [], visible: false, width: 300 },
	}));
	stored.set("lh:right-panel-layout", JSON.stringify({ version: 1, views }));
}
function assertTourCleared() {
	assert.equal(stored.has(TOUR_STEP_KEY), false);
	const saved = JSON.parse(stored.get("lh:right-panel-layout")!);
	assert.deepEqual(saved.views.map((view: { key: string[] }) => view.key), [["session", "chat_real"]]);
}

async function mountTour(options: { chooseCourse?: boolean } = {}) {
	const pushed: string[] = [];
	const downloads: string[] = [];
	const script = buildTutorialScript();
	const mounted = await mountPluginChrome({ activate() {} }, <TutorialScreen script={script} chooseCourse={!!options.chooseCourse} timing={fast} />, {
		pathname: "/tutorial", fetch: spy, push: href => pushed.push(href),
		prepareDom(dom) {
			const prototype = dom.window.HTMLElement.prototype;
			Object.defineProperty(dom.window, "location", { configurable: true, value: new URL("http://fixture/tutorial") });
			Object.defineProperty(dom.window, "localStorage", { configurable: true, value: { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => void stored.set(k, v), removeItem: (k: string) => void stored.delete(k) } });
			const session = new Map<string, string>();
			const sessionStorage = { getItem: (k: string) => session.get(k) ?? null, setItem: (k: string, v: string) => void session.set(k, v), removeItem: (k: string) => void session.delete(k) };
			for (const [name, value] of Object.entries({ sessionStorage, localStorage: dom.window.localStorage, location: dom.window.location, ResizeObserver: class { observe() {} unobserve() {} disconnect() {} }, IntersectionObserver: class { observe() {} unobserve() {} disconnect() {} takeRecords() { return []; } },
				SVGElement: (dom.window as unknown as { SVGElement?: unknown }).SVGElement ?? class {},
				Path2D: class { moveTo() {} lineTo() {} arc() {} rect() {} closePath() {} bezierCurveTo() {} quadraticCurveTo() {} addPath() {} }, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) }))
				Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
			Object.defineProperty(prototype, "getAnimations", { configurable: true, value: () => [] });
			Object.defineProperty(prototype, "offsetWidth", { configurable: true, get() { return this.clientWidth; } });
			prototype.scrollIntoView = function () {};
			// The map draws on a canvas: give it a context that accepts every call.
			const gradient = { addColorStop() {} };
			const context: object = new Proxy({ canvas: null }, {
				get: (target, name) => name in target ? (target as Record<string | symbol, unknown>)[name]
					: name === "measureText" ? () => ({ width: 8, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 })
						: name === "getImageData" ? () => ({ data: new Uint8ClampedArray(4) })
							: name === "getTransform" ? () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 })
								: typeof name === "string" && name.startsWith("create") ? () => gradient : () => {},
				set: (target, name, value) => { (target as Record<string | symbol, unknown>)[name] = value; return true; },
			});
			Object.defineProperty(dom.window.HTMLCanvasElement.prototype, "getContext", { configurable: true, value: () => context });
			const click = prototype.click;
			prototype.click = function (this: HTMLElement) {
				if (this.tagName === "A" && this.hasAttribute("download")) { downloads.push(this.getAttribute("download") ?? ""); return; }
				if (this.tagName === "INPUT" && (this as HTMLInputElement).type === "file") return;
				click.call(this);
			};
			URL.createObjectURL = () => "blob:fixture";
			URL.revokeObjectURL = () => {};
		},
	});
	const doc = mounted.document;
	const text = () => doc.body.textContent ?? "";
	const until = async (what: string, check: () => boolean) => {
		for (let i = 0; i < 300; i++) {
			if (check()) return;
			await act(async () => { await delay(10); });
		}
		assert.fail(`timed out waiting for ${what}: ${text().slice(0, 600)}`);
	};
	const title = () => doc.querySelector("#tour-title")?.textContent ?? "";
	const at = (id: string) => until(`step ${id}`, () => title() === TOUR_STEPS.find(s => s.id === id)!.title);
	const button = (label: string | RegExp) => [...doc.querySelectorAll<HTMLElement>("button")].find(b => typeof label === "string" ? b.textContent?.trim() === label : label.test(b.textContent ?? ""));
	const press = async (label: string | RegExp) => { const b = button(label); assert.ok(b, `button ${label}`); await mounted.click(b); };
	const next = () => mounted.click(doc.querySelector<HTMLElement>('[data-testid="tour-next"]')!);
	const option = async (label: string) => {
		const choice = [...doc.querySelectorAll<HTMLElement>('[data-testid="question-dock"] [role="radio"]')].find(o => o.textContent?.includes(label));
		assert.ok(choice, `option ${label}`);
		await mounted.click(choice);
	};
	const submitDock = () => act(async () => { doc.querySelector('[data-testid="question-dock"] form')!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })); });
	return { ...mounted, doc, text, until, at, title, press, next, option, submitDock, pushed, downloads };
}

test("drives every step on the real components, with no AI call and no student write", async () => {
	await as(() => access(() => {}));
	const chat = await as(() => stores.chatStore.createChat("My own session").id);
	const before = await records();
	network = [];
	stored.clear();
	seedLayouts();
	const t = await mountTour();
	try {
		// 1. Welcome, over the opening of the scripted lesson.
		await t.at("welcome");
		assert.equal(t.doc.querySelector(TOUR_STEPS[0]!.target!), t.doc.querySelector('[data-testid="tour-coach"]'), "the first step points at the tour card");
		await t.until("the lesson", () => t.text().includes("Why is the sky blue? I see it every day"));
		assert.match(t.text(), /Tour · step 1 of 10/);

		// 2. The prober asks what you know: answered for real in the dock.
		await t.next();
		await t.at("probe");
		await t.until("the probe question", () => t.text().includes("What do you already know about why the sky is blue?"));
		await t.option("Sunlight is made of many colours");
		await t.submitDock();
		// 3. The tutor's reply arrives through the turn stream, and the tour moves on.
		await t.at("plan");
		await t.until("the plan", () => t.text().includes("Here's the route I'll take"));
		assert.ok(t.doc.querySelector('[data-testid="plan-chip"]'), "the Plan chip in the session bar");
		assert.ok(t.doc.querySelector('[data-testid="plan-block-full"]'), "the plan block in the transcript");
		assert.equal(stored.get(TOUR_STEP_KEY), "2");

		// 4. A predict question with confidence.
		await t.next();
		await t.at("predict");
		await t.until("the confidence rail", () => /confidence/i.test(t.doc.querySelector('[data-testid="question-dock"]')?.textContent ?? ""));
		await t.option("Blue");
		await t.submitDock();
		await t.at("side");
		await t.until("the teaching", () => t.text().includes("Yes, blue. Here's why."));

		await t.until("the scattering plot", () => !!t.doc.querySelector('[data-testid="md-figure"] svg[role="img"][aria-label*="Blue"][aria-label*="Red"]'));

		// 5. A side question: Next asks it, and the thread opens beside the lesson.
		assert.ok(t.doc.querySelector('[data-testid="side-conversation-button"]'), "the side-question button beside the explanation");
		await t.next();
		await t.until("the side answer", () => t.doc.querySelector('[data-testid="tour-coach"] [aria-live="polite"]')?.textContent === "Done.");
		await t.at("side");

		// 6. The knowledge map grows: the real map reads the scripted map, before and after.
		await t.next();
		await t.at("graph");
		await t.until("the map scene", () => !!t.doc.querySelector('[data-testid="tour-graph"]'));
		assert.equal(t.doc.querySelector('[data-testid="import-notes"]'), null);
		// The map's own chain table lists what it holds: the lesson's later ideas arrive after the extraction.
		await t.until("Reasoning chains button", () => t.text().includes("Reasoning chains"));
		stored.set("lh.graph.camera.v1", "another-tab");
		await t.press("Reasoning chains");
		await t.until("the grown map", () => /4 chains · 6 nodes/.test(t.text()) && t.text().includes("Why is the sky blue?"));

		// The chain table stays open across the refit, even after the old remount delay.
		await act(async () => { await delay(650); });
		assert.match(t.text(), /4 chains · 6 nodes/);
		assert.equal(stored.get("lh.graph.camera.v1"), "another-tab");

		// 7. Practice.
		await t.next();
		await t.at("practice");
		await t.until("the practice problem", () => t.text().includes("why the setting Sun looks orange or red"));

		// 8. Upload: read locally, then sent with the next message, which the tour answers.
		await t.next();
		await t.at("upload");
		assert.equal(t.doc.querySelector('[data-testid="model-control"], [data-testid="dictation-toggle"], [data-testid="attach-files"]'), null);
		const input = await (async () => { await t.until("the upload control", () => !!t.doc.querySelector('[data-testid="upload-input"]')); return t.doc.querySelector<HTMLInputElement>('[data-testid="upload-input"]')!; })();
		await act(async () => {
			Object.defineProperty(input, "files", { configurable: true, get: () => [new File(["Rayleigh scattering notes"], "notes.md")] });
			input.dispatchEvent(new window.Event("change", { bubbles: true }));
		});
		await t.until("the ready file", () => !!t.doc.querySelector('[data-testid="upload-ready"]'));
		assert.match(t.text(), /notes\.md.*Read and ready\. We don't keep the original file\./);
		await t.until("the step marked done", () => t.doc.querySelector('[data-testid="tour-coach"] [aria-live="polite"]')?.textContent === "Done.");

		// 9. Expiry and Keep live on the sidebar row: the session list shows the
		// tour's lesson on top, five days left, and Keep is answered in the browser.
		await t.next();
		await t.at("keep");
		assert.equal(t.doc.querySelector('[data-testid="session-pin"]'), null, "no Keep in the session bar");
		const list = async () => (await (await globalThis.fetch("/api/chats")).json()).chats as { id: string; tour?: boolean; pinned: boolean; warnAt: string | null; expiresAt: string | null }[];
		const [lesson, ...rest] = await list();
		assert.equal(lesson!.id, TUTORIAL_CHAT_ID);
		assert.equal(lesson!.tour, true);
		assert.equal(lesson!.pinned, false);
		assert.equal(countdownDays(lesson!), 5);
		assert.deepEqual(rest.map(c => c.id), [chat]);
		const kept = await globalThis.fetch(`/api/hosted/sessions/${TUTORIAL_CHAT_ID}/pin`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ pinned: true }) });
		assert.deepEqual(await kept.json(), { pinned: true, expiresAt: null, warnAt: null });
		assert.equal((await list())[0]!.pinned, true);

		// 10. Finish: no course added and none to choose, so home.
		await t.next();
		await t.at("finish");
		assert.match(t.text(), /Ask about anything you're studying, or pick a UU course in My courses\./);
		await t.press("Go to the home page");
		assert.deepEqual(t.pushed, ["/"]);
		assertTourCleared();
	} finally { await t.close(); }

	// Only reads went past the transport; the student's records are unchanged.
	assert.deepEqual(network.filter(r => !r.startsWith("GET ")), []);
	assert.ok(!network.some(r => /\/api\/(chat|graph|jobs|activity)\b|\/api\/chats\/(tutorial|chat_)/.test(r)), network.join("\n"));
	assert.deepEqual(await records(), before);
	assert.deepEqual((await as(() => stores.chatStore.listChats())).map(c => c.id), [chat]);
});

test("Next does each step for the student, Back returns, and a reload resumes", async () => {
	stored.clear();
	seedLayouts();
	network = [];
	let t = await mountTour();
	try {
		for (const id of ["welcome", "probe", "plan", "predict", "side"] as const) {
			await t.at(id);
			if (id !== "side") await t.next();
		}
		await t.until("the scripted teaching", () => t.text().includes("Yes, blue. Here's why."));
		await t.press("Back");
		await t.at("predict");
		await t.until("the predict question again", () => !!t.doc.querySelector('[data-testid="question-dock"]'));
		assert.equal(stored.get(TOUR_STEP_KEY), "3");
	} finally { await t.close(); }
	// A reload: the same step, with the lesson where it was.
	t = await mountTour();
	try {
		await t.at("predict");
		await t.until("the predict question", () => t.text().includes("Which colour do you think it sends sideways the most?"));
		await t.press("Skip tour");
		assertTourCleared();
		assert.deepEqual(t.pushed, ["/"]);
	} finally { await t.close(); }
	assert.deepEqual(network.filter(r => !r.startsWith("GET ")), []);
});

test("a late file read cannot recreate an attachment after skipping the tour", async () => {
	const { pendingUpload } = await import("../components/hosted-upload.tsx");
	stored.clear();
	stored.set(TOUR_STEP_KEY, String(TOUR_STEPS.findIndex(step => step.id === "upload")));
	const t = await mountTour();
	try {
		await t.at("upload");
		await t.until("file input", () => !!t.doc.querySelector('input[type="file"]'));
		const input = t.doc.querySelector('input[type="file"]')!;
		Object.defineProperty(input, "files", { configurable: true, value: [new File(["notes"], "private.md")] });
		await act(async () => { input.dispatchEvent(new window.Event("change", { bubbles: true })); });
		assert.match(t.text(), /Reading private.md/);
		await t.press("Skip tour");
		await act(async () => { await delay(800); });
		assert.equal(pendingUpload(TUTORIAL_CHAT_ID), undefined);
		assert.equal(pendingUpload("tutorial-practice"), undefined);
	} finally { await t.close(); }
});

test("the scripted graph cannot replace or resurrect another tab's map shape", async () => {
	const { studentGraph } = await import("../components/hosted/student-graph.ts");
	stored.clear();
	stored.set("uuais.mapOwner", "alice");
	stored.set("uuais.mapShape", "alice-shape");
	const t = await mountTour();
	try {
		await t.at("welcome");
		assert.ok(await studentGraph());
		assert.equal(stored.get("uuais.mapShape"), "alice-shape");
		stored.set("uuais.mapOwner", "bob");
		stored.set("uuais.mapShape", "bob-shape");
		await t.press("Skip tour");
	} finally { await t.close(); }
	assert.equal(stored.get("uuais.mapShape"), "bob-shape");
});

test("hands over to /courses when the student chose to pick a course and has none", async () => {
	stored.clear();
	stored.set(TOUR_STEP_KEY, String(TOUR_STEPS.length - 1));
	const t = await mountTour({ chooseCourse: true });
	try {
		await t.at("finish");
		await t.until("the course hand-over", () => t.text().includes("Choose the course you're studying."));
		await t.press("Choose a course");
		assert.deepEqual(t.pushed, ["/courses"]);
	} finally { await t.close(); }
});

test("hands over to the first real lesson on the latest course, the way the Study button starts one", async () => {
	await atlas();
	// Added the way the course page's button adds it: with the syllabus version the page shows.
	const op = (operation: string, body: unknown) => as(async () => (await coursesRequest(new Request("http://app/api/hosted/courses/" + operation, { method: "POST", body: JSON.stringify(body) }), operation)).json());
	const view = await op("course", { ref: "se/uu/1MA013", term: null }) as { term: string | null };
	await op("enrol", { ref: "se/uu/1MA013", term: view.term });
	stored.clear();
	stored.set(TOUR_STEP_KEY, String(TOUR_STEPS.length - 1));
	network = [];
	const t = await mountTour({ chooseCourse: true });
	try {
		await t.at("finish");
		await t.until("the course", () => /Your first lesson: .+\. You can edit the opening message first\./.test(t.text()));
		await t.press("Start my first lesson");
		// The tour has ended: the Course selector's own start dialog takes over.
		await t.until("the start dialog", () => !!t.doc.querySelector("textarea"));
		assert.equal(t.doc.querySelector('[data-testid="tour-coach"]'), null);
		const textarea = t.doc.querySelector("textarea")!;
		assert.match(textarea.value || (textarea as { defaultValue?: string }).defaultValue || "", new RegExp(`^I'm studying .+ \\(1MA013\\)\\. Help me learn it according to the syllabus${view.term ? " valid from .+" : ""}\\. \\[atlas:se/uu/1MA013${view.term ? "@" + view.term : ""}\\]$`));
		// Let the transport's deferred restore run, as it does before any click in a browser.
		await act(async () => { await delay(5); });
		await t.press("Start lesson");
		await t.until("the lesson to open", () => t.pushed.length === 1);
	} finally { await t.close(); }
	const id = t.pushed[0]!.slice("/chat/".length);
	assert.ok(await as(() => stores.chatStore.getChat(id)), "the real session exists");
	const link = await as(async () => (await import("../src/hosted/courses.ts")).readCourses().sessions[id]);
	assert.equal(link?.ref, "se/uu/1MA013");
	assert.ok(network.includes("POST /api/chats") && network.includes("POST /api/hosted/courses/linkSession"), network.join("\n"));
});

test("the transport answers the tour's own requests, refuses other writes and passes reads through", async () => {
	const server = new TutorialServer(buildTutorialScript(), fast);
	const seen: string[] = [];
	const target = { fetch: (async (input: RequestInfo | URL, init?: RequestInit) => { seen.push(`${init?.method ?? "GET"} ${String(input)}`); return Response.json({ passed: true }); }) as typeof fetch, location: { origin: "http://fixture" } };
	const restore = installTutorialFetch(server, target);
	try {
		const post = (path: string, body: unknown) => target.fetch(path, { method: "POST", body: JSON.stringify(body) });
		assert.equal((await post("/api/chat", { chatId: TUTORIAL_CHAT_ID, input: { type: "text", text: "Hello" } })).status, 200);
		const stream = await (await target.fetch(`/api/chats/${TUTORIAL_CHAT_ID}/stream`)).text();
		assert.match(stream, /\[DONE\]/);
		const record = await (await target.fetch(`/api/chats/${TUTORIAL_CHAT_ID}`)).json() as { messages: { role: string }[]; turnInFlight: boolean };
		assert.equal(record.turnInFlight, false);
		assert.equal(record.messages.at(-1)?.role, "assistant");
		// A side question streams its answer as NDJSON and is kept with the lesson.
		server.setTeachStage("taught");
		const side = await (await post(`/api/chats/${TUTORIAL_CHAT_ID}/side-chats`, { text: "Why not violet?", quotes: ["scattering"], requestId: "ask_1" })).text();
		assert.match(side.trim().split("\n").at(-1)!, /"type":"done"/);
		assert.equal(server.sideThreads()[0]!.messages[0]!.text, "Why not violet?");
		// Writes about anything else never leave the browser.
		assert.equal((await post("/api/chat", { chatId: "chat_real", input: { type: "text", text: "Hi" } })).status, 403);
		assert.equal((await target.fetch("/api/settings/appearance", { method: "PUT", body: "{}" })).status, 403);
		assert.equal((await post("/api/graph/positions", {})).status, 200);
		assert.deepEqual(await (await target.fetch("/api/chats")).json(), { passed: true });
		assert.deepEqual(seen, ["GET /api/chats"]);
		assert.deepEqual(server.refused, ["POST /api/chat", "PUT /api/settings/appearance"]);
	} finally { restore(); }
	assert.notEqual(target.fetch.name, "wrapped");
});
