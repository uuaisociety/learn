import React, { act } from "react";
import assert from "node:assert/strict";
import { test } from "node:test";
import { strToU8, zipSync } from "fflate";
import type { MaterialFile, ShelfState } from "../lib/hosted-materials.ts";

import { FetchXhr } from "./helpers/fetch-xhr.ts";
process.env.LH_HOSTED = "1";
Object.assign(globalThis, { React });
Object.assign(globalThis, { XMLHttpRequest: FetchXhr });
const { mountPluginChrome } = await import("./helpers/plugin-chrome.tsx"); // after LH_HOSTED: it loads the message renderer
const { choose } = await import("../components/hosted/materials-files.ts");
const { MaterialsPage, MaterialsCard } = await import("../components/hosted/materials.tsx");
const { typedFile } = await import("../components/hosted-upload.tsx");
const { MessageResponse } = await import("../components/ai-elements/message.tsx");
const { QuestionDock } = await import("../components/question-dock.tsx");
const { openingMessage } = await import("../components/course-selector.tsx");
const settle = (ms = 20) => act(async () => { await new Promise(resolve => setTimeout(resolve, ms)); });
const text = (name: string, content = "Tentamen") => new File([content], name, { type: "text/plain" });

test("a selection is sorted into what can be added and what can't, with the reason", async () => {
	const zip = new File([zipSync({
		"Kurs/Tenta 2024.pdf": strToU8("%PDF"), "Kurs/Slides.pptx": strToU8("x"), "__MACOSX/._Tenta 2024.pdf": strToU8("x"), "Kurs/.DS_Store": strToU8("x"), "Kurs/tom.txt": new Uint8Array(),
	}) as Uint8Array<ArrayBuffer>], "Kurs.zip");
	const { files, leftOut } = await choose([zip, text("Notes.md"), text("notes.txt"), text("photo.HEIC"), new File(["x"], "broken.zip")], ["notes.txt"]);
	assert.deepEqual(files.map(file => file.name), ["Tenta 2024.pdf", "Notes.md"]);
	assert.deepEqual(leftOut.map(file => [file.name, file.why]), [
		["Slides.pptx", "Save it as a PDF first"], ["tom.txt", "The file is empty"], ["photo.HEIC", "Save it as a JPEG or PDF first"],
		["broken.zip", "This .zip is damaged or locked with a password"], ["notes.txt", "A file with this name is already here"],
	]);
	// A small .zip that unpacks to a lot is refused from its own list of sizes, before anything is unpacked.
	const bomb = new File([zipSync({ "a.txt": new Uint8Array(30 * 1024 * 1024) }) as Uint8Array<ArrayBuffer>], "bomb.zip");
	assert.ok(bomb.size < 100_000);
	assert.deepEqual(await choose([bomb]), { files: [], leftOut: [{ name: "a.txt", why: "Larger than 25 MB" }] });
	const photos = new File([zipSync({ "Notes/page 1.JPG": strToU8("x"), "page2.png": strToU8("x") }) as Uint8Array<ArrayBuffer>], "Photos.zip");
	assert.deepEqual((await choose([photos])).files.map(({ file }) => typedFile(file).type), ["image/jpeg", "image/png"]);
	const many = await choose(Array.from({ length: 5 }, (_, i) => text(`${i}.txt`)), Array.from({ length: 98 }, (_, i) => `old ${i}`));
	assert.equal(many.files.length, 2);
	assert.equal(many.leftOut[0]!.why, "A course can have 100 files");
});

const file = (id: string, name: string, more: Partial<MaterialFile> = {}): MaterialFile => ({ id, name, type: "exam", pages: 4, addedAt: "2026-12-25T10:00:00Z", ...more });
function server(files: MaterialFile[] = [], ref = "se/uu/1MA013", slow?: (added: MaterialFile) => Response) {
	const permitted = files.length > 0;
	const shelf: ShelfState = { id: "11111111-1111-4111-8111-111111111111", ref, code: "1MA013", title: "Single Variable Calculus", permitted, files, messages: [] };
	const calls: string[] = [];
	const fetch = (async (input: string, init?: RequestInit) => {
		const path = String(input).replace("/api/hosted/", "").replace(shelf.id, "ID"), method = init?.method ?? "GET";
		if (path.startsWith("/gw/")) return Response.json({ source: "uuais", limitUsd: 0.25, remainingUsd: 0.2, limitReset: "weekly" });
		if (method !== "GET") calls.push(`${method} ${path}`);
		if (path === "courses/sessionMaterials") return Response.json({ ref: shelf.ref, code: shelf.code, title: shelf.title, shelf: shelf.id, files: shelf.files.length, permitted: shelf.permitted });
		if (path === "materials/ID/files" && method === "PATCH") {
			const { ids, type } = JSON.parse(String(init!.body)) as { ids: string[]; type: MaterialFile["type"] };
			calls.push(`${ids.join()}=${type}`);
			if (type === "other") return Response.json({ error: "Invalid request" }, { status: 400 });
			shelf.files = shelf.files.map(entry => ids.includes(entry.id) ? { ...entry, type } : entry);
			return Response.json({ files: shelf.files });
		}
		if (path === "materials/ID/files") {
			const form = init!.body as FormData, sent = form.get("file") as File;
			calls.push(`permitted=${form.get("permitted")}`);
			if (sent.name === "locked.pdf") return Response.json({ error: "password" }, { status: 400 });
			if (sent.name === "gone.txt") throw new Error("offline");
			const added = file("f" + (shelf.files.length + 1), sent.name);
			Object.assign(shelf, { permitted: true, files: [...shelf.files, added] });
			if (slow) return slow(added);
			return Response.json(added, { status: 201 });
		}
		if (path.endsWith("/pages/2")) return Response.json({ name: files[0]!.name, page: 2, pages: 4, text: "Beräkna gränsvärdet." });
		return Response.json(shelf);
	}) as typeof globalThis.fetch;
	return { shelf, calls, fetch };
}
const button = (document: Document, label: string) => {
	const found = [...document.querySelectorAll("button")].find(b => (b.getAttribute("aria-label") ?? b.textContent)!.trim() === label);
	assert.ok(found, `no button "${label}" in: ${document.body.textContent}`);
	return found as HTMLButtonElement;
};
async function pick(document: Document, files: File[]) {
	const input = document.querySelector<HTMLInputElement>('[data-testid="materials-input"]')!;
	Object.defineProperty(input, "files", { configurable: true, value: files });
	await act(async () => { input.dispatchEvent(new (document.defaultView as unknown as typeof globalThis).Event("change", { bubbles: true })); });
	await settle();
}
async function tick(document: Document, click: (element: HTMLElement) => Promise<void>) {
	const box = document.querySelector<HTMLInputElement>(".mat-tick input")!;
	box.checked = true;
	await click(box);
}

test("the first files need a yes about permission, and a file that fails says why", async () => {
	const { fetch, calls } = server();
	const started: unknown[] = [];
	const fixture = await mountPluginChrome({ activate() {} }, <MaterialsPage course="se/uu/1MA013" start={(...args) => started.push(args)} />, { fetch });
	const { document, click } = fixture;
	try {
		await settle();
		assert.match(document.body.textContent!, /Show your tutor what this course looks like/);
		assert.match(document.body.textContent!, /Only upload material you have permission to upload, distribute and use with an AI/);
		await pick(document, [text("Tenta.txt"), text("locked.pdf"), text("Slides.pptx")]);
		assert.match(document.body.textContent!, /Before you add 2 files.*Save it as a PDF first: Slides\.pptx/s);
		assert.equal(button(document, "Add 2 files").disabled, true);
		assert.ok(!calls.some(call => call.includes("/files")), "nothing is sent before the yes");
		await tick(document, click);
		await click(button(document, "Add 2 files"));
		await settle(60);
		assert.deepEqual(calls.filter(call => /files|permitted/.test(call)), ["POST materials/ID/files", "permitted=yes", "POST materials/ID/files", "permitted=yes"]);
		assert.match(document.body.textContent!, /Your tutor can now use 1 file: 1 old exam/);
		assert.match(document.body.textContent!, /This PDF is password-protected/);
		assert.doesNotMatch(document.body.textContent!, /Try again/, "the same file would fail the same way");
		assert.match(document.querySelector(".mat-head")!.textContent!, /^1 file/);
		await click(button(document, "Practise exam questions"));
		assert.deepEqual(started, [["practice", true]]);
		// The yes counts for the course.
		await pick(document, [text("Tenta 2.txt")]);
		await settle(40);
		assert.match(document.body.textContent!, /Your tutor can now use 2 files/);
	} finally { await fixture.close(); }
});

test("a file shows how far it is, page by page, and that it was added", async () => {
	let line!: (value: object) => void, end!: () => void;
	const { fetch } = server([file("f1", "Tenta 1.pdf")], "se/uu/1MA016", added => new Response(new ReadableStream({ start(stream) {
		line = value => stream.enqueue(new TextEncoder().encode(JSON.stringify(value) + "\n"));
		end = () => { line({ status: 201, body: added }); stream.close(); };
	} }), { headers: { "content-type": "application/x-ndjson; charset=utf-8" } }));
	const fixture = await mountPluginChrome({ activate() {} }, <MaterialsPage course="se/uu/1MA016" start={() => {}} />, { fetch });
	const { document } = fixture;
	const list = () => document.querySelector(".mat-files")!.textContent!;
	try {
		await settle();
		await pick(document, [text("Tenta 2.txt")]);
		assert.match(list(), /Adding your files: 0 of 1 done.*Tenta 2\.txtUploaded\. Waiting to be read/s);
		await act(async () => line({}));
		await settle();
		assert.match(list(), /Tenta 2\.txtReading/);
		assert.ok(document.querySelector(".mat-file [data-moving]"), "without pages to count, the bar moves");
		await act(async () => line({ page: 14, of: 40 }));
		await settle();
		assert.match(list(), /Reading page 14 of 4035%/);
		assert.equal(document.querySelector<HTMLElement>(".mat-file .uuais-bar i")!.getAttribute("style")!.replace(/\s/g, ""), "width:35%");
		await act(async () => end());
		await settle();
		assert.match(list(), /1 file added\./);
		assert.deepEqual([...document.querySelectorAll("li.mat-file")].map(row => /Added/.test(row.textContent!)), [false, true]);
	} finally { await fixture.close(); }
});

test("a lost connection says so, can be tried again, and is counted", async () => {
	const { fetch } = server([file("f1", "Tenta 1.pdf")], "se/uu/1MA017");
	const fixture = await mountPluginChrome({ activate() {} }, <MaterialsPage course="se/uu/1MA017" start={() => {}} />, { fetch });
	const { document } = fixture;
	const list = () => document.querySelector(".mat-files")!.textContent!;
	try {
		await settle();
		await pick(document, [text("gone.txt"), text("Tenta 2.txt")]);
		await settle(60);
		assert.match(list(), /1 of 2 files added\. 1 file didn't work\. See why in the list\./);
		assert.match(list(), /gone\.txtThe upload stopped\. Check your connection and try again\. Try again/);
	} finally { await fixture.close(); }
});

test("several files get one type together, and keep their own when that fails", async () => {
	const { fetch, calls } = server([file("f1", "a.pdf", { type: "other" }), file("f2", "b.pdf", { type: "other" }), file("f3", "c.pdf", { type: "notes" })], "se/uu/1MA018");
	const fixture = await mountPluginChrome({ activate() {} }, <MaterialsPage course="se/uu/1MA018" start={() => {}} />, { fetch });
	const { document, click } = fixture;
	const boxes = () => [...document.querySelectorAll<HTMLInputElement>(".mat-files input[type=checkbox]")];
	const types = () => [...document.querySelectorAll(".mat-files li .mat-note")].map(note => note.textContent!.split(" · ")[0]);
	const menu = () => document.querySelector<HTMLSelectElement>(".mat-tools select")!;
	const set = async (value: string) => {
		Object.defineProperty(menu(), "value", { configurable: true, value });
		await act(async () => { menu().dispatchEvent(new (document.defaultView as unknown as typeof globalThis).Event("change", { bubbles: true })); });
		await settle();
	};
	try {
		await settle();
		await click(button(document, "Select"));
		assert.equal(menu().disabled, true);
		await click(boxes()[1]!);
		await click(boxes()[2]!);
		assert.match(document.querySelector(".mat-tools")!.textContent!, /2 selected/);
		await set("exam");
		assert.ok(calls.includes("f1,f2=exam"));
		assert.deepEqual(types(), ["Old exam", "Old exam", "Lecture notes"]);
		assert.match(document.querySelector(".mat-tools")!.textContent!, /2 files set to Old exam/);
		await click(boxes()[0]!);
		await set("other"); // refused by this server
		assert.ok(calls.includes("f1,f2,f3=other"));
		assert.deepEqual(types(), ["Old exam", "Old exam", "Lecture notes"]);
		await click(button(document, "Done"));
		assert.equal(document.querySelectorAll(".mat-files .mat-meta select").length, 3);
	} finally { await fixture.close(); }
});

test("scans wait for a yes with a price, and a removed file can come back", async () => {
	const { fetch, calls } = server([file("f1", "Tenta.pdf"), file("f2", "Scan.pdf", { type: "notes", scans: { total: 30, readable: 20, read: 0, state: "waiting" } })]);
	const fixture = await mountPluginChrome({ activate() {} }, <MaterialsPage course="se/uu/1MA014" start={() => {}} />, { fetch });
	const { document, click } = fixture;
	try {
		await settle(40);
		assert.match(document.body.textContent!, /20 pages are photos or scans\..*about 40 seconds and uses (?:less than|about) \d+% of your weekly AI allowance/s);
		assert.ok(!calls.some(call => call.includes("read")));
		await click(button(document, "Remove Tenta.pdf"));
		assert.match(document.body.textContent!, /File removed/);
		assert.equal(document.querySelectorAll(".mat-file").length, 1);
		await click(button(document, "Undo"));
		assert.deepEqual([...document.querySelectorAll(".mat-name")].map(name => name.textContent), ["Tenta.pdf", "Scan.pdf"]);
		assert.ok(!calls.some(call => call.startsWith("DELETE")));
	} finally { await fixture.close(); }
});

test("links to a file open its page, and other links stay as they were", async () => {
	const { fetch } = server([file("f1", "Tenta.pdf")]);
	const { LessonMaterials } = await import("../components/hosted/materials.tsx");
	const fixture = await mountPluginChrome({ activate() {} }, <LessonMaterials chatId="chat_1"><MessageResponse>
		{"See [Tenta, p. 2](#material-f1-2), [this](#material-x-1), [the syllabus]([atlas:se/uu/1MA013@2025-HT]) and [a site](https://example.org)."}
	</MessageResponse></LessonMaterials>, { fetch });
	const { document, click } = fixture;
	try {
		assert.deepEqual([...document.querySelectorAll(".mat-src")].map(link => link.textContent), ["Tenta, p. 2"]);
		assert.doesNotMatch(document.body.textContent!, /blocked/);
		assert.equal(document.querySelector('a[href^="/courses#atlas="]')?.textContent, "1MA013");
		await click(document.querySelector<HTMLElement>(".mat-src")!);
		await settle(40);
		assert.match(document.querySelector(".mat-view")!.textContent!, /Tenta\.pdf.*Beräkna gränsvärdet\..*Page 2 of 4/s);
	} finally { await fixture.close(); }
});

test("Add files now opens the materials in the lesson, and the answer waits until the student is done", async () => {
	const { fetch, calls } = server([], "se/uu/1MA015"); // the page keeps one store per course
	const answers: unknown[] = [];
	const input = { question: "Do you have an old exam?", details: "Only add material you may use.", options: [{ label: "Add files now" }, { label: "Not now" }, { label: "I don't have any" }] };
	const fixture = await mountPluginChrome({ activate() {} }, <QuestionDock chatId="chat_2" toolName="ask_user_question" toolCallId="q1" input={input} expanded active onExpand={() => {}} onSubmit={answer => answers.push(answer)} />, { fetch });
	const { document, click } = fixture;
	try {
		await click(document.querySelector<HTMLElement>("[data-kbdrow='0']")!);
		await settle(40);
		assert.match(document.querySelector(".mat-dialog")!.textContent!, /Course materials1MA013.*Your lesson waits while you do this/s);
		assert.deepEqual(answers, []);
		await pick(document, [text("Tenta.txt")]);
		await tick(document, click);
		await click(button(document, "Add 1 file"));
		await settle(60);
		assert.ok(calls.includes("POST materials/ID/files"));
		await click(button(document, "Continue the lesson"));
		await settle();
		assert.equal(document.querySelector(".mat-dialog"), null);
		assert.equal(answers.length, 1);
		assert.match(JSON.stringify(answers[0]), /Add files now/);
	} finally { await fixture.close(); }
});

test("a file says plainly when its text could not be read", async () => {
	const { textNote } = await import("../components/hosted/materials.tsx");
	const scans = (total: number, read: number, state: "waiting" | "read" | "skipped", more = {}) => ({ scans: { total, readable: Math.min(total, 40), read, state, ...more } });
	const note = (more: Partial<MaterialFile>) => { const n = textNote(file("f1", "a.pdf", more)); return n && [n.title, ...n.details].join(" | "); };
	assert.equal(note({}), null);
	assert.equal(note(scans(4, 4, "read")), null);
	assert.equal(note(scans(4, 0, "waiting")), "Text not read yet | They are photos or scans.");
	assert.equal(note({ pages: 1, ...scans(1, 0, "waiting") }), "Text not read yet | It is a photo or scan.");
	assert.equal(note(scans(4, 0, "skipped")), "Text was not read | Your tutor can look at the file as pictures, but can't search it.");
	assert.equal(note(scans(1, 1, "read", { blank: 1 })), "Text on 1 of 4 pages could not be read | Your tutor can look at 1 page as a picture, but can't search it.");
	assert.equal(note({ pages: 50, ...scans(42, 40, "read"), leftOut: 3 }), "Text on 5 of 50 pages could not be read | Your tutor can look at 2 pages as pictures, but can't search them. | 3 pages left out, so your tutor can't see them. Split the PDF to add them.");
	assert.equal(note({ leftOut: 4 }), "Text could not be read | 4 pages left out, so your tutor can't see them. Split the PDF to add them.");
});

test("the course card counts files and warns before they are deleted", async () => {
	const { renderToStaticMarkup } = await import("react-dom/server");
	assert.match(renderToStaticMarkup(<MaterialsCard open={() => {}} />), /Add an old exam.*Add materials/s);
	assert.match(renderToStaticMarkup(<MaterialsCard summary={{ title: "Calculus", files: 2, summary: "2 old exams", deletesAt: "2027-07-14T10:00:00Z" }} open={() => {}} />),
		/2 old exams\. Your tutor uses them in this course\..*Deleted on 14 July unless you study this course before then/s);
	const subject = { ref: "se/uu/1MA013", term: null, code: "1MA013", title: "Calculus", school: false };
	assert.match(openingMessage({ ...subject, exams: true }, "practice"), /like the ones on the old exams in my course materials\. \[atlas:se\/uu\/1MA013\]/);
	assert.doesNotMatch(openingMessage({ ...subject, exams: true }, "teaching"), /old exams/);
});
