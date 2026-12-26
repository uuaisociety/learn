import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import { postFile, progressText, type FileProgress } from "../components/hosted/post-file.ts";

/** A request the test moves along by hand. */
class Xhr {
	static last: Xhr;
	status = 0; responseText = ""; type = "application/json"; sent: Record<string, string> = {};
	upload: any = {}; onload?: () => void; onerror?: () => void; onabort?: () => void; onprogress?: () => void;
	constructor() { Xhr.last = this; }
	open() {}
	send() {}
	abort() { this.onabort?.(); }
	setRequestHeader(name: string, value: string) { this.sent[name] = value; }
	getResponseHeader(name: string) { return name === "content-type" ? this.type : name === "x-uuais-unlock-url" ? "/gw/unlock?next=%2Fcourse" : null; }
	arrive(text: string) { this.responseText += text; this.onprogress?.(); }
	finish(status: number, text = "") { this.status = status; this.responseText += text; this.onload?.(); }
}
const went: string[] = [];
const location = { href: "http://app/course", replace: (url: string) => { went.push(url); } };
beforeEach(() => {
	mock.timers.enable({ apis: ["setTimeout"] });
	Object.assign(globalThis, { XMLHttpRequest: Xhr, document: { body: { dataset: { draftScope: "s1" } } }, window: Object.assign(new EventTarget(), { location }) });
});
afterEach(() => { mock.timers.reset(); for (const name of ["XMLHttpRequest", "document", "window"]) delete (globalThis as any)[name]; });
function start(signal?: AbortSignal) {
	const heard: FileProgress[] = [];
	const answer = postFile("/api/x", new FormData(), progress => heard.push(progress), signal);
	answer.catch(() => {});
	return { heard, answer, xhr: Xhr.last };
}

test("every step is reported, also when a line arrives in two parts", async () => {
	const { heard, answer, xhr } = start();
	assert.deepEqual(xhr.sent, { accept: "application/x-ndjson", "x-lh-page-scope": "s1" });
	xhr.upload.onprogress({ lengthComputable: true, loaded: 6, total: 10 });
	xhr.upload.onload();
	xhr.type = "application/x-ndjson; charset=utf-8";
	xhr.arrive('{}\n{"page":1,');
	xhr.arrive('"of":2}\n');
	xhr.finish(200, '{"page":2,"of":2}\n{"status":201,"body":{"id":"f1"}}\n');
	assert.deepEqual(await answer, { status: 201, body: { id: "f1" } });
	assert.deepEqual(heard, [
		{ stage: "uploading", sent: 0 }, { stage: "uploading", sent: .6 }, { stage: "queued" },
		{ stage: "reading" }, { stage: "reading", page: 1, of: 2 }, { stage: "reading", page: 2, of: 2 },
	]);
});

test("an upload that stands still is given up, one that is being read is not", async () => {
	const stuck = start();
	mock.timers.tick(44_000);
	stuck.xhr.upload.onprogress({ lengthComputable: true, loaded: 1, total: 10 });
	mock.timers.tick(44_000);
	assert.equal(stuck.heard.length, 2);
	mock.timers.tick(2_000);
	await assert.rejects(stuck.answer, /connection was lost/);
	const reading = start();
	reading.xhr.upload.onload();
	mock.timers.tick(600_000);
	reading.xhr.finish(201, '{"id":"f1"}');
	assert.equal((await reading.answer).status, 201);
});

test("refusals, cut-off answers and cancelling", async () => {
	const refused = start();
	refused.xhr.finish(403, '{"error":"permission"}');
	assert.deepEqual(await refused.answer, { status: 403, body: { error: "permission" } });
	const slow = start();
	slow.xhr.finish(408, "<html>");
	assert.deepEqual(await slow.answer, { status: 408, body: { error: "slow" } });
	const proxy = start();
	proxy.xhr.finish(502, "<html>");
	assert.deepEqual(await proxy.answer, { status: 502, body: null });
	const cut = start();
	cut.xhr.type = "application/x-ndjson";
	cut.xhr.finish(200, '{"page":1,"of":2}\n');
	await assert.rejects(cut.answer, /connection was lost/);
	const stop = new AbortController(), cancelled = start(stop.signal);
	stop.abort(new Error("cancelled"));
	await assert.rejects(cancelled.answer, /cancelled/);
	await assert.rejects(start(AbortSignal.abort(new Error("already"))).answer, /already/);
});

test("a locked session goes to the unlock page", async () => {
	const { answer, xhr } = start();
	xhr.finish(423, "{}");
	assert.equal((await answer).status, 423);
	assert.deepEqual(went, ["/gw/unlock?next=%2Fcourse"]);
});

test("progress in plain words", () => {
	assert.deepEqual(progressText({ stage: "uploading", sent: .5 }, 9_800_000), { text: "Uploading 4.9 of 9.8 MB", share: .5 });
	assert.deepEqual(progressText({ stage: "uploading", sent: .5 }, 900), { text: "Uploading", share: .5 });
	assert.deepEqual(progressText({ stage: "queued" }, 900), { text: "Uploaded. Waiting to be read" });
	assert.deepEqual(progressText({ stage: "reading" }, 900), { text: "Reading" });
	assert.deepEqual(progressText({ stage: "reading", page: 14, of: 40 }, 900), { text: "Reading page 14 of 40", share: .35 });
});
