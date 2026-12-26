/** The hosted session expiry and Keep on sidebar rows, and the upload control,
 *  end to end: the real components, their requests answered by the real hosted
 *  routes and the student's sealed records. */
import { FetchXhr } from "./helpers/fetch-xhr.ts";
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { parseHTML } from "linkedom";
import { installModalDom } from "./modal-dom.ts";

const root = mkdtempSync(join(tmpdir(), "lh-hosted-controls-"));
Object.assign(process.env, {
	UUAIS_HOSTED: "1", LH_HOSTED: "1", UUAIS_DATA_DIR: join(root, "volume"),
	LH_DATA_DIR: join(root, "legacy"), LH_AUTH_FILE: join(root, "auth.json"),
});
const dom = parseHTML("<!doctype html><html><body></body></html>");
Object.defineProperty(dom.document, "oninput", { configurable: true, value: null });
Object.assign(globalThis, { window: dom.window, document: dom.document, Element: dom.window.Element,
	HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true });
const restoreDom = installModalDom(dom);
// Anchor downloads are recorded, not followed.
const downloads: string[] = [];
dom.window.HTMLElement.prototype.click = function (this: HTMLElement) {
	if (this.tagName === "A") downloads.push(this.getAttribute("href") ?? "");
	else this.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
};

(globalThis as { __uuaisPolicy?: unknown }).__uuaisPolicy = {
	version: 1, updatedAt: new Date().toISOString(), killSwitch: false,
	models: { tutor: { id: "t" }, side: { id: "t" }, background: { id: "t" }, vision: { id: "t" }, safety: { id: "t", mode: "off" } },
	allowlist: ["t"], sessions: { expireDays: 30, warnFromDay: 23 }, uploads: { maxBytes: 4096, maxPdfPages: 1 },
};

Object.assign(globalThis, { XMLHttpRequest: FetchXhr });
const { createRoot } = await import("react-dom/client");
const { lease } = await import("../src/hosted/tenant.ts");
const { access, read } = await import("../src/hosted/db.ts");
const { student } = await import("../src/hosted/student.ts");
const { stores } = await import("../src/server/index.ts");
const chatsRoute = await import("../app/api/chats/route.ts");
const { ServerEventsProvider } = await import("../components/server-events.tsx");
const { HostedKeepRow, countdownDays, countdownText } = await import("../components/hosted-session-controls.tsx");
const { SessionRow } = await import("../components/sidebar.tsx");
const { UploadContext, HostedUploadButton, HostedUploadStrip, pendingUpload, typedFile } = await import("../components/hosted-upload.tsx");

const key = randomBytes(32);
function as<T>(fn: () => T) {
	const scope = lease("alice", Buffer.from(key), 30_000);
	return scope.run(async () => { try { return await fn(); } finally { scope.release(); } });
}
const requests: string[] = [];
const originalFetch = globalThis.fetch;
globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
	const path = String(url);
	requests.push(`${init?.method ?? "GET"} ${path}`);
	if (path === "/api/chats" && (init?.method ?? "GET") === "GET") return as(() => chatsRoute.GET());
	if (path.startsWith("/api/hosted/")) return as(() => student(new Request("http://app" + path, init), path));
	return new Response(null, { status: 404 });
}) as typeof fetch;
after(() => {
	globalThis.fetch = originalFetch;
	restoreDom();
	rmSync(root, { recursive: true, force: true });
});

const text = () => document.body.textContent ?? "";
async function until(what: string, check: () => boolean) {
	for (let i = 0; i < 200; i++) {
		if (check()) return;
		await act(async () => { await delay(10); });
	}
	assert.fail(`timed out waiting for ${what}: ${text().slice(0, 400)}`);
}
const quiet = { close() {}, onOpen() {}, onEvent() {} };
async function mount(node: React.ReactNode) {
	const host = document.createElement("div");
	document.body.append(host);
	const reactRoot = createRoot(host);
	await act(async () => { reactRoot.render(<ServerEventsProvider connect={() => quiet}>{node}</ServerEventsProvider>); });
	return { host, unmount: () => act(async () => { reactRoot.unmount(); host.remove(); }) };
}
const DAY = 86_400_000;
const activity = (id: string, at: number) => as(() => access(db => db.prepare("UPDATE records SET last_activity_at=? WHERE id=?").run(at, "chat:" + id)));

/** The sidebar's own list item for a session, from the hosted list route. */
async function listed(id: string) {
	const body = await (await fetch("/api/chats")).json() as { chats: { id: string; title: string }[] };
	return body.chats.find(chat => chat.id === id)!;
}
const row = (chat: { id: string; title: string }) => <HostedKeepRow chat={chat} hosted>
	{(item) => <SessionRow chat={item as never} active={false} onOpen={() => {}} />}
</HostedKeepRow>;

it("turns a row orange from day 23, and keeps and unkeeps it through the pin route", async () => {
	const id = await as(() => stores.chatStore.createChat("Light and colour").id);
	// Day 10 of inactivity: a quiet Keep, no countdown yet.
	await activity(id, Date.now() - 10 * DAY);
	let view = await mount(row(await listed(id)));
	const pin = () => view.host.querySelector<HTMLElement>('[data-testid="session-pin"]')!;
	await until("the row's Keep", () => !!view.host.querySelector('[data-testid="session-pin"]'));
	assert.equal(view.host.querySelector("[data-expiring]"), null);
	assert.equal(pin().getAttribute("data-row-keep"), "idle");
	assert.equal(pin().getAttribute("aria-pressed"), "false");
	assert.equal(pin().getAttribute("aria-label"), "Keep Light and colour");
	await view.unmount();

	// Day 25: five days left. The row says so in words, not only in orange.
	await activity(id, Date.now() - 25 * DAY);
	view = await mount(row(await listed(id)));
	await until("the countdown", () => view.host.querySelector("[data-expiring]")?.textContent?.includes("Deletes in 5 days") ?? false);
	assert.equal(pin().getAttribute("data-row-keep"), "expiring");
	assert.equal(pin().getAttribute("aria-label"), "Keep Light and colour");

	await act(async () => { pin().click(); });
	await until("kept", () => pin().getAttribute("aria-pressed") === "true");
	assert.equal(view.host.querySelector("[data-expiring]"), null);
	assert.equal(pin().getAttribute("data-row-keep"), "kept");
	assert.match(text(), /Kept Light and colour\./);
	assert.equal(await as(() => access(db => db.prepare("SELECT pinned FROM records WHERE id=?").get("chat:" + id)?.pinned)), 1);
	assert.ok(requests.includes(`PUT /api/hosted/sessions/${id}/pin`));

	await act(async () => { pin().click(); });
	await until("unkept", () => pin().getAttribute("aria-pressed") === "false");
	assert.match(view.host.querySelector("[data-expiring]")?.textContent ?? "", /Deletes in 5 days/);
	await view.unmount();
});

it("words the countdown plainly", () => {
	const now = Date.parse("2026-12-21T12:00:00Z");
	const keep = (left: number, warnIn = -1) => ({ pinned: false, expiresAt: new Date(now + left * DAY).toISOString(), warnAt: new Date(now + warnIn * DAY).toISOString() });
	assert.equal(countdownDays(keep(5, 2), now), null);
	assert.equal(countdownDays(keep(7), now), 7);
	assert.equal(countdownDays(keep(0.2), now), 1);
	assert.equal(countdownDays({ pinned: true, expiresAt: null, warnAt: null }, now), null);
	assert.deepEqual([0, 1, 4].map(countdownText), ["Deletes today", "Deletes in 1 day", "Deletes in 4 days"]);
});

it("uploads through the hosted route, keeps only the readable form and names the failure", async () => {
	const id = await as(() => stores.chatStore.createChat("Notes").id);
	const view = await mount(<><HostedUploadStrip chatId={id} /><HostedUploadButton chatId={id} /></>);
	const input = view.host.querySelector<HTMLInputElement>('[data-testid="upload-input"]')!;
	const choose = (file: File) => act(async () => {
		Object.defineProperty(input, "files", { configurable: true, get: () => [file] });
		input.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
	});
	// A Markdown file without a browser-supplied type is still accepted.
	assert.equal(typedFile(new File(["x"], "notes.md")).type, "text/markdown");
	await choose(new File(["# Rayleigh scattering\nShort waves scatter more."], "notes.md"));
	await until("the ready chip", () => !!view.host.querySelector('[data-testid="upload-ready"]'));
	assert.match(text(), /notes\.md.*Read and ready\. We don't keep the original file\./);
	const ready = pendingUpload(id)!;
	assert.ok(ready);
	const entry = await as(() => read<{ chatId: string; markdown: string }>("upload", ready.id));
	assert.equal(entry?.chatId, id);
	assert.match(entry!.markdown, /Rayleigh/);

	await choose(new File([new Uint8Array(8)], "data.bin", { type: "application/octet-stream" }));
	await until("the failure", () => /That file type isn't supported/.test(text()));
	// The ready file is still waiting.
	assert.equal(pendingUpload(id)?.id, ready.id);

	await act(async () => { view.host.querySelector<HTMLElement>(`[aria-label="Remove notes.md"]`)!.click(); });
	assert.equal(pendingUpload(id), undefined);
	await choose(new File([new Uint8Array(5000)], "big.txt", { type: "text/plain" }));
	await until("the size failure", () => /That file is too large/.test(text()));
	await view.unmount();
});

it("never displays a raw upload transport exception", async () => {
	const view = await mount(<UploadContext.Provider value={{ async upload() { throw new Error("private proxy detail"); } }}>
		<HostedUploadStrip chatId="offline" /><HostedUploadButton chatId="offline" />
	</UploadContext.Provider>);
	try {
		const input = view.host.querySelector('[data-testid="upload-input"]')!;
		Object.defineProperty(input, "files", { value: [new File(["x"], "notes.md")] });
		await act(async () => { input.dispatchEvent(new dom.window.Event("change", { bubbles: true })); });
		assert.match(text(), /The upload stopped\. Check your connection and try again\./);
		assert.doesNotMatch(text(), /private proxy detail/);
	} finally { await view.unmount(); }
});

it("a failed pin keeps the row as it was and never announces the exception", async () => {
	const saved = globalThis.fetch;
	globalThis.fetch = (async () => { throw new Error("private proxy detail"); }) as typeof fetch;
	const view = await mount(row({ id: "offline", title: "Offline", pinned: false, expiresAt: null, warnAt: null } as never));
	try {
		const pin = view.host.querySelector<HTMLElement>('[data-testid="session-pin"]')!;
		await act(async () => pin.click());
		await until("the failure", () => /Couldn't update the session/.test(text()));
		assert.equal(pin.getAttribute("aria-pressed"), "false");
		assert.doesNotMatch(text(), /private proxy detail/);
	} finally {
		globalThis.fetch = saved;
		await view.unmount();
	}
});

it("keeps waiting, reading and failed scans out of the composer until retry succeeds", async () => {
	const saved = globalThis.fetch;
	const chat = "scan-retry";
	let attempts = 0;
	const first = Promise.withResolvers<Response>();
	globalThis.fetch = async url => {
		const path = String(url);
		if (path === "/gw/api/ai-keys/usage") return Response.json({ source: "uuais", limitUsd: 0.09, limitReset: "weekly" });
		if (path.endsWith("/uploads")) return Response.json({
			id: "scans", name: "Exam.pdf", textPages: 1, scannedPages: 6, pagesLeftOut: 0, scanNumbers: [2, 3, 4, 5, 6, 7],
		}, { status: 201 });
		assert.equal(path, "/api/hosted/sessions/scan-retry/uploads/scans/transcribe");
		return ++attempts === 1 ? first.promise : Response.json({ completed: 6 });
	};
	const view = await mount(<><HostedUploadStrip chatId={chat} /><HostedUploadButton chatId={chat} /></>);
	const button = (label: string) => [...view.host.querySelectorAll("button")].find(b => b.textContent === label)!;
	try {
		const input = view.host.querySelector('[data-testid="upload-input"]')!;
		Object.defineProperty(input, "files", { value: [new File(["example"], "Exam.pdf")] });
		await act(async () => { input.dispatchEvent(new dom.window.Event("change", { bubbles: true })); });
		assert.match(text(), /Exam.pdf: 6 scanned pages. Reading them uses about 1% of this week's allowance/);
		assert.match(text(), /isn't attached yet/);
		assert.equal(pendingUpload(chat), undefined);
		assert.equal(attempts, 0);
		await act(async () => { button("Read pages").click(); });
		assert.match(text(), /Reading pages.*isn't attached yet/);
		assert.equal(pendingUpload(chat), undefined);
		await act(async () => { first.resolve(Response.json({ completed: 2, error: "uuais_quota" }, { status: 429 })); });
		assert.match(text(), /Read 2 of 6 scanned pages.*used this week's AI allowance/);
		assert.equal(pendingUpload(chat), undefined);
		await act(async () => { button("Try again").click(); });
		assert.equal(attempts, 2);
		assert.equal(pendingUpload(chat)?.id, "scans");
		assert.match(text(), /Read and ready/);
	} finally { globalThis.fetch = saved; await view.unmount(); }
});

it("names skipped and capped pages, removes scan-only files and omits unavailable allowance estimates", async () => {
	const saved = globalThis.fetch;
	const chat = "scan-skip";
	let choice = 0;
	const scans = [[2, 4, 5], [1], Array.from({ length: 22 }, (_, i) => i + 1)];
	globalThis.fetch = async url => {
		const path = String(url);
		if (path === "/gw/api/ai-keys/usage") {
			if (choice === 2) throw new Error("private proxy detail");
			return Response.json({ source: choice === 1 ? "own" : "uuais", limitUsd: 2, limitReset: "weekly" });
		}
		if (path.endsWith("/uploads")) {
			const scanNumbers = scans[choice]!;
			return Response.json({ id: "scans" + choice, name: "Exam.pdf", textPages: choice ? 0 : 2,
				scannedPages: scanNumbers.length, pagesLeftOut: Math.max(0, scanNumbers.length - 20), scanNumbers }, { status: 201 });
		}
		assert.ok(path.endsWith(choice === 2 ? "/transcribe" : "/skip"));
		return Response.json({});
	};
	const view = await mount(<><HostedUploadStrip chatId={chat} /><HostedUploadButton chatId={chat} /></>);
	const choose = () => act(async () => {
		const input = view.host.querySelector('[data-testid="upload-input"]')!;
		Object.defineProperty(input, "files", { configurable: true, value: [new File(["example"], "Exam.pdf")] });
		input.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
	});
	const click = (label: string) => act(async () => { [...view.host.querySelectorAll("button")].find(b => b.textContent === label)!.click(); });
	try {
		await choose();
		assert.match(text(), /less than 1%/);
		await click("Skip");
		assert.equal(pendingUpload(chat)?.id, "scans0");
		assert.match(text(), /Pages 2, 4–5 are not included/);
		choice++;
		await choose();
		assert.equal(pendingUpload(chat), undefined);
		assert.doesNotMatch(text(), /allowance/);
		await click("Skip");
		assert.equal(pendingUpload(chat), undefined);
		assert.doesNotMatch(text(), /Exam.pdf/);
		choice++;
		await choose();
		assert.doesNotMatch(text(), /allowance|private proxy detail/);
		assert.match(text(), /Only the first 20 scanned pages can be read. Pages 21–22 are not included/);
		await click("Read pages");
		assert.equal(pendingUpload(chat)?.id, "scans2");
		assert.match(text(), /Pages 21–22 are not included/);
	} finally { globalThis.fetch = saved; await view.unmount(); }
});
