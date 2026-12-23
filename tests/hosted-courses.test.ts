/** Hosted Course selector: sealed per-student courses, the shared read-only atlas,
 *  tutor instructions after the shared prompt prefix, export and erasure. */
import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, writeFileSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { Value } from "typebox/value";
import { strFromU8, unzipSync } from "fflate";

const checkout = process.env.UUAIS_ATLAS_DIR;
const root = mkdtempSync(join(tmpdir(), "lh-hosted-courses-"));
const gatewayKey = randomBytes(32);
const appKey = randomBytes(32);
const keys = { alice: randomBytes(32), bob: randomBytes(32) };
type User = keyof typeof keys;
Object.assign(process.env, {
	UUAIS_HOSTED: "1", UUAIS_GATEWAY_HMAC_SECRET: gatewayKey.toString("base64url"),
	UUAIS_APP_HMAC_SECRET: appKey.toString("base64url"), UUAIS_DATA_DIR: join(root, "volume"),
	UUAIS_ATLAS_DIR: join(import.meta.dirname, "..", "plugins", "course-selector", "tests", "fixtures", "atlas"),
	LH_DATA_DIR: join(root, "legacy"), LH_AUTH_FILE: join(root, "auth.json"),
});
const { lease } = await import("../src/hosted/tenant.ts");
const { access, write } = await import("../src/hosted/db.ts");
const { guarded } = await import("../src/hosted/entry.ts");
const { refreshPolicy } = await import("../src/hosted/policy.ts");
const { atlas, atlasStatus } = await import("../src/hosted/atlas.ts");
const { hostedCourseContributions, readCourses } = await import("../src/hosted/courses.ts");
const { enrolmentText } = await import("../plugins/course-selector/src/instructions.ts");
const { stores, handleChatRequest, isTurnRunning } = await import("../src/server/index.ts");
const { chatStore } = stores;

function signed(fields: object, key = gatewayKey) {
	const iat = Math.floor(Date.now() / 1000);
	const body = "v1." + Buffer.from(JSON.stringify({ iat, exp: iat + 60, ...fields })).toString("base64url");
	return body + "." + createHmac("sha256", key).update(body).digest("base64url");
}
const auth = (uid: User) => ({ "x-uuais-identity": signed({ uid, sid: "opaque", admin: false }), "x-uuais-data-key": keys[uid].toString("base64url") });
function as<T>(uid: User, fn: () => T) {
	const key = lease(uid, Buffer.from(keys[uid]), 30_000);
	return key.run(async () => { try { return await fn(); } finally { key.release(); } });
}

const servers: Server[] = [];
async function listen(server: Server) {
	servers.push(server);
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	return "http://127.0.0.1:" + (server.address() as AddressInfo).port;
}
const policy = {
	version: 1, updatedAt: new Date().toISOString(), killSwitch: false,
	models: { tutor: { id: "test/tutor", effort: "medium" }, side: { id: "test/side" }, background: { id: "test/task" },
		vision: { id: "test/task" }, safety: { id: "test/task", mode: "off" } },
	allowlist: ["test/tutor", "test/task", "test/side"], sessions: { expireDays: 30, warnFromDay: 23 },
	uploads: { maxBytes: 4096, maxPdfPages: 1 },
};
const calls: { fields: Record<string, unknown>; body: Record<string, unknown> }[] = [];
let origin: string;
before(async () => {
	process.env.UUAIS_GATEWAY_INTERNAL_URL = await listen(createServer(async (req, res) => {
		const ai = req.url === "/ai/v1/chat/completions";
		const token = String(req.headers[ai ? "x-uuais-app-auth" : "x-uuais-internal"]);
		const fields = JSON.parse(Buffer.from(token.split(".")[1]!, "base64url").toString());
		const chunks = [];
		for await (const chunk of req) chunks.push(chunk);
		const body = JSON.parse(Buffer.concat(chunks).toString() || "{}");
		if (!ai) return void res.end(JSON.stringify(req.url === "/internal/policy" ? policy : {}));
		calls.push({ fields, body });
		res.writeHead(200, { "content-type": "text/event-stream" });
		const choices = [{ index: 0, delta: { role: "assistant", content: "Hosted answer" }, finish_reason: null }];
		res.write("data: " + JSON.stringify({ id: "r", object: "chat.completion.chunk", model: body.model, choices }) + "\n\n");
		res.write("data: " + JSON.stringify({ id: "r", object: "chat.completion.chunk", model: body.model, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }) + "\n\n");
		res.end("data: [DONE]\n\n");
	}));
	await refreshPolicy();
	for (const uid of ["alice", "bob"] as const) await as(uid, () => access(() => {}));
	// The Next handler only serves pages here; the course API is the entry's own.
	origin = await listen(createServer(guarded(async (_req, res) => { res.writeHead(200).end("page"); })));
	await atlas();
});
after(async () => {
	for (const server of servers) {
		server.closeAllConnections();
		await new Promise<void>(resolve => server.close(() => resolve()));
	}
	rmSync(root, { force: true, recursive: true });
});

async function call<T = Record<string, any>>(uid: User, operation: string, input?: unknown): Promise<{ status: number; body: T }> {
	const res = await fetch(origin + "/api/hosted/courses/" + operation, input === undefined
		? { headers: auth(uid) }
		: { method: "POST", headers: { ...auth(uid), "content-type": "application/json" }, body: JSON.stringify(input) });
	return { status: res.status, body: await res.json() as T };
}

function files(dir: string): string[] {
	return readdirSync(dir).flatMap(name => {
		const path = join(dir, name);
		return statSync(path).isDirectory() ? files(path) : [path];
	});
}

test("the shared atlas: state, search, course and school pages read the baked-in data", async () => {
	const { status, body: state } = await call("alice", "state");
	assert.equal(status, 200);
	assert.deepEqual(state.source, { label: "course-atlas", counts: { courses: 3, programmes: 1, school: 3, institutions: 1 } });
	assert.equal(state.error, null);
	assert.equal(state.loading, false);
	assert.equal(state.lang, "en");
	assert.deepEqual(state.progress, { enrolments: [], outcomes: {} });
	const { body: hits } = await call<{ ref: string }[]>("alice", "search", { query: "envariabel" });
	assert.equal(hits[0]?.ref, "se/uu/1MA013");
	const { body: course } = await call("alice", "course", { ref: "se/uu/1MA013", term: null });
	assert.equal(course.ref, "se/uu/1MA013");
	assert.ok(course.syllabus.learning_outcomes.length > 0);
	const { body: school } = await call("alice", "school", { ref: "se/skolverket/MATE1C00X" });
	assert.equal(school.ref, "se/skolverket/MATE1C00X");
	assert.equal((await call("alice", "course", { ref: "../../etc" })).status, 400);
	assert.equal((await call("alice", "course", { ref: "se/uu/NOPE00" })).status, 400);
	assert.equal((await call("alice", "drop", {})).status, 404);
	assert.equal((await fetch(origin + "/courses", { headers: auth("alice") })).status, 200);
});

test("two students cannot see each other's courses, and nothing is stored in plaintext", async () => {
	const enrolled = await call("alice", "enrol", { ref: "se/uu/1BG220", term: "2024-VT" });
	assert.equal(enrolled.status, 200);
	const title = enrolled.body.progress.enrolments[0].title as string;
	assert.ok(title);
	assert.deepEqual(enrolled.body.progress.enrolments.map((e: { ref: string; term: string }) => [e.ref, e.term]), [["se/uu/1BG220", "2024-VT"]]);
	const lo = (await call("alice", "course", { ref: "se/uu/1BG220", term: "2024-VT" })).body.syllabus.learning_outcomes[0].id as string;
	const marked = await call("alice", "mark", { ref: "se/uu/1BG220", term: "2024-VT", id: lo, status: "demonstrated" });
	assert.equal(marked.body.progress.outcomes["se/uu/1BG220@2024-VT"][lo].status, "demonstrated");
	assert.equal(marked.body.progress.enrolments[0].totals.demonstrated, 1);
	assert.equal((await call("alice", "settings", { lang: "sv" })).body.lang, "en");

	const bob = (await call("bob", "state")).body;
	assert.deepEqual(bob.progress, { enrolments: [], outcomes: {} });
	assert.equal(bob.lang, "en");
	assert.equal((await call("bob", "unenrol", { ref: "se/uu/1BG220" })).status, 200);
	assert.equal((await call("alice", "state")).body.progress.enrolments.length, 1, "bob's request cannot touch alice's record");
	await as("bob", () => assert.deepEqual(readCourses().enrolments, []));

	// A session can only be linked by its owner.
	const chat = await as("alice", () => chatStore.createChat("Study").id);
	assert.equal((await call("bob", "linkSession", { sessionId: chat, ref: "se/uu/1BG220", term: null, title: "x" })).status, 400);
	assert.equal((await call("alice", "linkSession", { sessionId: chat, ref: "se/uu/1BG220", term: "2024-VT", title: title })).status, 200);
	await as("alice", () => assert.equal(readCourses().sessions[chat]?.ref, "se/uu/1BG220"));

	for (const [uid, expect] of [["alice", 1], ["bob", 0]] as const) {
		const zip = unzipSync(new Uint8Array(await (await fetch(origin + "/api/hosted/export", { headers: auth(uid) })).arrayBuffer()));
		const courses = JSON.parse(strFromU8(zip["courses.json"]!));
		assert.equal(courses.enrolments.length, expect, uid);
	}

	// Only the student databases (and their SQLite sidecars) are written under UUAIS_DATA_DIR.
	const written = files(process.env.UUAIS_DATA_DIR!);
	for (const file of written) assert.match(file, /\/users\/(?:alice|bob)\.db(?:-wal|-shm)?$/, file);
	for (const file of written) {
		const bytes = readFileSync(file);
		for (const plain of ["1BG220", title, "2024-VT", "demonstrated", "learning", '"lang"']) assert.ok(!bytes.includes(plain), `${plain} in ${file}`);
	}
});

test("the tutor gets the plugin's instructions and tools, with the student's courses after a byte-identical prefix", async () => {
	const system = (body: Record<string, unknown>) => {
		const message = (body.messages as { role: string; content: unknown }[]).find(m => m.role === "system" || m.role === "developer");
		return typeof message?.content === "string" ? message.content : JSON.stringify(message?.content);
	};
	const first: Record<string, Record<string, unknown>> = {};
	for (const uid of ["alice", "bob"] as const) {
		const id = await as(uid, () => chatStore.createChat("Lakes").id);
		const response = await as(uid, () => handleChatRequest(new Request("http://app/api/chat", {
			method: "POST", body: JSON.stringify({ chatId: id, input: { type: "text", text: "Teach me about lakes" } }),
		})));
		assert.equal(response.status, 200, await response.text());
		for (let i = 0; i < 300 && await as(uid, () => isTurnRunning(id)); i++) await delay(20);
		first[uid] = calls.find(c => c.fields.chatId === id && c.fields.role === "tutor")!.body;
		assert.ok(first[uid], uid);
	}
	const { hostedGuidance } = await import("../src/hosted/guidance.ts");
	const guidance = "\n\n---\n\n" + hostedGuidance;
	const withoutCourses = system(first.bob!);
	const shared = withoutCourses.slice(0, -guidance.length);
	const own = system(first.alice!);
	assert.ok(withoutCourses.endsWith(guidance) && own.endsWith(guidance));
	assert.match(guidance, /Studenthälsan.*Självmordslinjen.*90101.*112/);
	assert.match(guidance, /cannot see, browse or check local files or folders.*only uploads shared in this session/);
	assert.doesNotMatch(shared, /Studenthälsan|Självmordslinjen/);
	assert.match(shared, /The Course selector holds official course syllabi/);
	assert.doesNotMatch(shared, /chosen these courses/, "a student without courses gets only the shared text");
	assert.ok(own.startsWith(shared), "alice's system prompt extends the shared prefix");
	const lines = await as("alice", () => readCourses().enrolments.map(e => e));
	assert.equal(lines.length, 1);
	const tail = own.slice(shared.length, -guidance.length);
	assert.match(tail, /^\nThe learner has chosen these courses in the Course selector/);
	assert.ok(tail.includes("[atlas:se/uu/1BG220@2024-VT]") && tail.includes("(1 outcomes shown so far)"));
	assert.equal(tail, enrolmentText([`- ${lines[0]!.title} [atlas:se/uu/1BG220@2024-VT] (1 outcomes shown so far)`]));
	assert.equal(JSON.stringify(first.alice!.tools), JSON.stringify(first.bob!.tools), "identical tool schemas");
	const names = (first.alice!.tools as { function: { name: string } }[]).map(t => t.function.name);
	for (const tool of ["atlas_find_courses", "atlas_read_course", "atlas_read_school_syllabus", "course_budget"]) assert.ok(names.includes(tool), tool);
	for (const tool of ["read", "find", "research"]) assert.ok(!names.includes(tool), tool);
});

test("tutor tools read syllabi and record outcomes in the student's own record", async () => {
	const chat = await as("bob", () => chatStore.createChat("Calculus").id);
	await as("bob", async () => {
		const { tools, instructions } = hostedCourseContributions({ chatId: chat, agent: "teacher" }, []);
		assert.equal(instructions.length, 1);
		const byName = Object.fromEntries(tools.map(t => [t.name, t]));
		const found = await byName.atlas_find_courses!.execute("1", { query: "1MA013" });
		assert.match((found.content[0] as { text: string }).text, /\[atlas:se\/uu\/1MA013\]/);
		const read = await byName.atlas_read_course!.execute("2", { ref: "1MA013" });
		assert.match((read.content[0] as { text: string }).text, /## Learning outcomes/);
		assert.equal(readCourses().sessions[chat]?.ref, "se/uu/1MA013", "reading a syllabus links the session");
		const term = (read.details as { term: string }).term;
		const recorded = await byName.atlas_record_outcome!.execute("3", { ref: "se/uu/1MA013", outcome: "LO1", status: "demonstrated" });
		assert.match((recorded.content[0] as { text: string }).text, /^Recorded LO1 as demonstrated\. The learner has now shown 1 of \d+ outcomes\.$/);
		assert.equal(readCourses().outcomes[`se/uu/1MA013@${term}`]?.LO1?.by, "tutor");
		await assert.rejects(byName.atlas_record_outcome!.execute("4", { ref: "se/uu/1MA013", outcome: "LO99", status: "demonstrated" }), /not an outcome/);
		assert.deepEqual(hostedCourseContributions({ chatId: chat, agent: "prober" }, []).tools.map(t => t.name),
			["atlas_find_courses", "atlas_read_course", "atlas_read_school_syllabus", "course_budget"]);
	});
	await as("alice", () => assert.equal(readCourses().outcomes["se/uu/1MA013@" + "2025-HT"], undefined));
});

test("only explicit course starts can save budgets, even before enrolment; Clear and removal reset the question", async () => {
	const ref = "se/uu/1MA013";
	const chatId = await as("alice", () => chatStore.createChat("Calculus").id);
	const params = { hours: null, estimate: 15, goal: "Prepare for the calculus exam" };
	const role = (agent: "prober" | "teacher" | "practice") => hostedCourseContributions({ chatId, agent }, []);
	await as("alice", async () => {
		const prober = role("prober");
		const save = prober.tools.find(t => t.name === "course_budget")!;
		assert.ok(Value.Check(save.parameters, params));
		assert.ok(Value.Check(save.parameters, { ...params, hours: [12, 12] }));
		for (const change of [{ hours: [0, 5] }, { hours: [40, 501] }, { hours: [3] }, { hours: "5" }, { estimate: 0 }, { goal: "" }, { ref }])
			assert.ok(!Value.Check(save.parameters, { ...params, ...change }));
		assert.ok(!role("practice").tools.some(t => t.name === "course_budget"));
		assert.ok(!hostedCourseContributions({ chatId, agent: "teacher" }, ["course_budget"]).tools.some(t => t.name === "course_budget"));
		await prober.tools.find(t => t.name === "atlas_read_course")!.execute("read", { ref });
		assert.doesNotMatch(role("prober").instructions.join(""), /Budget needed/);
		await assert.rejects(save.execute("free", params), /not started for a course/);
	});
	const start = { ref, term: "2025-HT", title: "Calculus" };
	assert.equal((await call("alice", "linkSession", { ...start, sessionId: chatId })).status, 200);
	await as("alice", async () => {
		assert.match(role("prober").instructions.join(""), /Session course: "Calculus".*Budget needed/);
		const save = role("prober").tools.find(t => t.name === "course_budget")!;
		for (const change of [{ hours: [9, 2] }, { hours: [1, Infinity] }, { estimate: NaN }, { goal: " " }])
			await assert.rejects(save.execute("invalid", { ...params, ...change }), /Invalid course time budget/);
		await role("prober").tools.find(t => t.name === "atlas_read_course")!.execute("other", { ref: "1BG220" });
		await save.execute("unsure", params);
		const budget = readCourses().budgets![ref]!;
		assert.deepEqual(budget, { ...params, hours: [10, 20], setAt: budget.setAt });
		assert.ok(Number.isFinite(Date.parse(budget.setAt)));
		await assert.rejects(save.execute("again", params), /already has a budget/);
		const teacher = role("teacher");
		assert.match(teacher.instructions.join(""), /Budget saved.*\n.*planned 10–20 h/);
		await teacher.tools.find(t => t.name === "course_budget")!.execute("exact", { ...params, hours: [12, 12] });
		assert.deepEqual(readCourses().budgets![ref]!.hours, [12, 12]);
	});
	assert.equal((await call("bob", "budget", { ref, hours: [5, 10] })).status, 400);
	assert.equal((await call("bob", "state")).body.progress.budgets, undefined);
	for (const hours of [[10, 5], [-1, 5], [0, 1], [1, 501], [5], ["5", 10], {}])
		assert.equal((await call("alice", "budget", { ref, hours })).status, 400);
	const edited = (await call("alice", "budget", { ref, hours: [40, 500] })).body.progress.budgets[ref];
	assert.deepEqual(edited.hours, [40, 500]);
	assert.equal(edited.goal, params.goal);
	assert.equal(edited.estimate, params.estimate);
	await call("alice", "mark", { ...start, id: "LO1", status: "needs_work" });
	const second = await as("alice", () => chatStore.createChat("Calculus again").id);
	await call("alice", "linkSession", { ...start, sessionId: second });
	await as("alice", () => {
		const prompt = hostedCourseContributions({ chatId: second, agent: "prober" }, []).instructions.join("");
		assert.match(prompt, /Budget saved.*\n.*planned 40 h\+.*LO1 needs_work/);
		assert.doesNotMatch(prompt, /Budget needed/);
	});
	assert.equal((await call("alice", "budget", { ref, hours: null })).body.progress.budgets[ref], undefined);
	await as("alice", async () => {
		assert.match(role("prober").instructions.join(""), /Budget needed/);
		await role("prober").tools.find(t => t.name === "course_budget")!.execute("again", params);
	});
	await call("alice", "enrol", start);
	assert.equal((await call("alice", "unenrol", { ref })).body.progress.budgets[ref], undefined);
	await as("alice", async () => {
		await role("prober").tools.find(t => t.name === "course_budget")!.execute("save", params);
	});
	const zip = unzipSync(new Uint8Array(await (await fetch(origin + "/api/hosted/export", { headers: auth("alice") })).arrayBuffer()));
	assert.equal(JSON.parse(strFromU8(zip["courses.json"]!)).budgets[ref].goal, params.goal);
	for (const file of files(process.env.UUAIS_DATA_DIR!)) assert.ok(!readFileSync(file).includes(params.goal));
});

test("erasure removes the student's courses with the account", async () => {
	assert.equal((await call("alice", "state")).body.progress.enrolments.length, 1);
	assert.ok((await call("alice", "state")).body.progress.budgets["se/uu/1MA013"]);
	const erase = await fetch(origin + "/internal/users/alice/erase", { method: "POST", headers: { "x-uuais-internal": signed({ path: "/internal/users/alice/erase" }) } });
	assert.equal(erase.status, 204);
	const after = (await call("alice", "state")).body;
	assert.deepEqual(after.progress, { enrolments: [], outcomes: {} });
	assert.equal(after.lang, "en");
	assert.equal((await call("bob", "state")).body.progress.enrolments.length, 0);
	await as("bob", () => assert.ok(Object.keys(readCourses().outcomes).length === 1, "bob's own progress is untouched"));
});

test("legacy language preferences cannot change the hosted page, export or tutor language", async () => {
	await as("bob", () => write("courses", "0", { ...readCourses(), lang: "sv" }));
	assert.equal((await call("bob", "state")).body.lang, "en");
	const zip = unzipSync(new Uint8Array(await (await fetch(origin + "/api/hosted/export", { headers: auth("bob") })).arrayBuffer()));
	assert.equal(JSON.parse(strFromU8(zip["courses.json"]!)).lang, "en");
	const ref = "se/uu/1MA013";
	const current = (await call("bob", "course", { ref, term: "2025-HT" })).body;
	assert.equal(current.syllabus.lang, "en");
	assert.equal(current.untranslated, false);
	assert.equal(current.ownerName.en, "UU");
	const original = (await call("bob", "course", { ref, term: "2022-HT" })).body;
	assert.equal(original.syllabus.lang, "sv");
	assert.equal(original.untranslated, true);
	const chatId = await as("bob", () => chatStore.createChat("Versions").id);
	await call("bob", "linkSession", { sessionId: chatId, ref: ref + "@2022-HT" });
	await as("bob", async () => {
		const { tools } = hostedCourseContributions({ chatId, agent: "teacher" }, []);
		const byName = Object.fromEntries(tools.map(t => [t.name, t]));
		const read = await byName.atlas_read_course!.execute("read", { ref: "1MA013" });
		assert.equal((read.details as { term: string }).term, "2022-HT");
		assert.match((read.content[0] as { text: string }).text, /UU has not translated this syllabus into English.*Swedish original/);
		await byName.atlas_record_outcome!.execute("mark", { ref, outcome: "LO2", status: "demonstrated" });
		assert.equal(readCourses().outcomes[ref + "@2022-HT"]?.LO2?.by, "tutor");
		await assert.rejects(byName.atlas_record_outcome!.execute("bad", { ref: ref + "@2099-VT", outcome: "LO1", status: "demonstrated" }), /not available/);
		const english = await byName.atlas_read_course!.execute("read", { ref: ref + "@2025-HT" });
		assert.match((english.content[0] as { text: string }).text, /Single Variable Calculus.*UU/);
	});
});

test("enrolment and learner marks use the resolved syllabus and reject nonexistent outcomes or terms", async () => {
	const ref = "se/uu/1MA013";
	const enrol = (await call("bob", "enrol", { ref: ref + "@2007-HT" })).body;
	assert.equal(enrol.progress.enrolments[0].term, "2007-HT");
	const mark = { ref, id: "LO1", status: "demonstrated" };
	const result = await call("bob", "mark", mark);
	assert.equal(result.body.progress.outcomes[ref + "@2007-HT"].LO1.by, "learner");
	assert.equal(result.body.progress.outcomes[ref], undefined);
	assert.equal((await call("bob", "mark", { ...mark, id: "LO99" })).status, 400);
	assert.equal((await call("bob", "enrol", { ref, term: "2099-VT" })).status, 400);
	await call("bob", "unenrol", { ref });
});

test("atlas status follows its configured root and programme syllabi load beside the programme", async () => {
	const original = process.env.UUAIS_ATLAS_DIR!;
	try {
		process.env.UUAIS_ATLAS_DIR = "relative";
		const invalid = (await call("bob", "state")).body;
		assert.equal(invalid.loading, false);
		assert.ok(invalid.error);
		assert.equal(invalid.source, null);
		const other = join(root, "other-atlas");
		const dir = join(other, "data", "se", "uu", "programs", "TEST");
		mkdirSync(join(dir, "syllabus"), { recursive: true });
		process.env.UUAIS_ATLAS_DIR = other;
		writeFileSync(join(dir, "..", "..", "institution.yaml"), "private diagnostic: [");
		const failure = await call("bob", "search", { query: "TEST" });
		assert.equal(failure.body.error, "The course data is not available.");
		assert.equal(atlasStatus().error, failure.body.error);
		writeFileSync(join(dir, "..", "..", "institution.yaml"), "name: {en: UU}");
		writeFileSync(join(dir, "program.yaml"), "code: TEST\nkind: program");
		writeFileSync(join(dir, "syllabus", "2024-VT.en.yaml"), "lang: en\ntitle: Programme syllabus");
		process.env.UUAIS_ATLAS_DIR = other;
		assert.equal(atlasStatus().atlas, null);
		const programme = await call("bob", "course", { ref: "se/uu/TEST" });
		assert.equal(programme.status, 200);
		assert.equal(programme.body.syllabus.title, "Programme syllabus");
	} finally {
		process.env.UUAIS_ATLAS_DIR = original;
		await atlas();
	}
});

test("programmes, packages and discontinued courses remain searchable without allowing new enrolment", async () => {
	const original = process.env.UUAIS_ATLAS_DIR!;
	const sample = join(root, "catalogue");
	const base = join(sample, "data/se/uu");
	const student = await as("alice", readCourses);
	try {
		mkdirSync(base, { recursive: true });
		writeFileSync(join(base, "institution.yaml"), "name: {en: UU}");
		for (const kind of ["program", "package", "course"]) {
			const dir = join(base, kind === "course" ? "courses" : "programs", kind);
			mkdirSync(dir, { recursive: true });
			writeFileSync(join(dir, kind === "course" ? "course.yaml" : "program.yaml"), JSON.stringify({
				code: kind, kind, title: { en: kind }, discontinued: kind === "course",
			}));
		}
		process.env.UUAIS_ATLAS_DIR = sample;
		for (const kind of ["program", "package", "course"]) {
			const ref = "se/uu/" + kind;
			const hit = (await call("alice", "search", { query: kind })).body[0];
			assert.equal(hit.kind, kind);
			if (kind === "course") assert.equal(hit.discontinued, true);
			assert.equal((await call("alice", "enrol", { ref })).status, 400);
			assert.equal((await call("alice", "course", { ref })).body.record.kind, kind);
		}
		await as("alice", () => write("courses", "0", { ...student, enrolments: ["program", "package", "course"].map(code => ({
			ref: "se/uu/" + code, title: code, term: null, addedAt: "2025-01-01",
		})) }));
		const state = (await call("alice", "state")).body;
		assert.equal(state.progress.enrolments.filter((e: { readOnly?: boolean }) => e.readOnly).length, 2);
		assert.equal((await call("alice", "unenrol", { ref: "se/uu/program" })).status, 400);
		assert.equal((await call("alice", "enrol", { ref: "se/uu/course" })).status, 200);
	} finally {
		await as("alice", () => write("courses", "0", student));
		process.env.UUAIS_ATLAS_DIR = original;
		await atlas();
	}
});

test("Stage A hosted reader preserves a legacy plan through a same-term switch and tutor session", { skip: !checkout }, async () => {
	const original = process.env.UUAIS_ATLAS_DIR!;
	const student = await as("alice", readCourses);
	const ref = "se/uu/5AK250";
	const term = "2026-HT";
	const amended = term + ".v2";
	const chatId = await as("alice", () => chatStore.createChat("Amendments").id);
	try {
		process.env.UUAIS_ATLAS_DIR = checkout;
		assert.equal((await call("alice", "course", { ref })).body.term, amended);
		const old = { ref, term, title: "Classics" };
		await as("alice", () => write("courses", "0", { ...student, enrolments: [old], sessions: { [chatId]: old },
			outcomes: { [ref + "@" + term]: { LO1: { status: "demonstrated" } } } }));
		assert.equal((await call("alice", "course", { ref })).body.term, term);
		const result = (await call("alice", "enrol", { ref, term: amended })).body.progress;
		assert.equal(result.enrolments[0].variant, 2);
		assert.equal(result.outcomes[ref + "@" + amended].LO1.status, "demonstrated");
		await as("alice", async () => {
			assert.equal(readCourses().sessions[chatId]?.variant, 1);
			const tool = hostedCourseContributions({ chatId, agent: "teacher" }, []).tools.find(t => t.name === "atlas_read_course")!;
			const answer = await tool.execute("read", { ref });
			assert.match((answer.content[0] as { text: string }).text, /Autumn 2026 · Older/);
		});
		await call("alice", "mark", { ref, term: amended, id: "LO1", status: "needs_work" });
		const back = (await call("alice", "enrol", old)).body.progress;
		assert.equal(back.outcomes[ref + "@" + term].LO1.status, "demonstrated");
		assert.equal(back.outcomes[ref + "@" + amended].LO1.status, "needs_work");
	} finally {
		await as("alice", () => write("courses", "0", student));
		process.env.UUAIS_ATLAS_DIR = original;
		await atlas();
	}
});

test("Stage B2 hosted pages load programme tracks, prose, snapshots and reverse links", { skip: !checkout }, async () => {
	const original = process.env.UUAIS_ATLAS_DIR!;
	const { curriculumView, memberRow } = await import("../plugins/course-selector/src/curriculum.ts");
	const page = async (code: string) => (await call("bob", "course", { ref: "se/uu/" + code })).body;
	try {
		process.env.UUAIS_ATLAS_DIR = checkout;
		const chemistry = curriculumView((await page("TKT2Y")).curricula, "en");
		assert.equal(chemistry.tracks.size, 2);
		assert.equal(chemistry.selected?.label, "Plan for Autumn 2026");
		assert.equal(chemistry.semesters.size, 10);
		const first = memberRow(chemistry.semesters.get(1)![0]!.entries[0]!, "en");
		assert.equal(first.status, "Compulsory");
		assert.equal(first.ref, "se/uu/1KB016");
		assert.ok((await page(first.code)).partOf.some((p: { ref: string }) => p.ref === "se/uu/TKT2Y"));
		const maths = (await page("TMA2M")).curricula;
		assert.ok(!curriculumView(maths, "en").tracks.has("TILM"));
		assert.match(curriculumView(maths, "en", { showDiscontinued: true }).tracks.get("TILM")!, /Discontinued/);
		assert.match(curriculumView((await page("JJU2Y")).curricula, "en").prose!.sv!, /Juristprogrammet/);
		const pack = curriculumView((await page("MV001")).curricula, "en");
		assert.equal(pack.snapshot, "22 December 2026");
		assert.equal(memberRow(pack.semesters.get(undefined)![0]!.entries[0]!, "en").status, undefined);
		const medicine = curriculumView((await page("MLA2Y")).curricula, "en");
		const missing = [...medicine.semesters.values()].flat().flatMap(g => g.entries).find(e => e.code === "3PA025")!;
		assert.equal(missing.ref, undefined);
		assert.match(memberRow(missing, "en").url, /uu.se.*3PA025/);
	} finally {
		process.env.UUAIS_ATLAS_DIR = original;
		await atlas();
	}
});
