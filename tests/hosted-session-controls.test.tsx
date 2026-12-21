/** The hosted session controls (countdown, Keep, Export) and the upload control,
 *  end to end: the real components, their requests answered by the real hosted
 *  routes and the student's sealed records. */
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

const { createRoot } = await import("react-dom/client");
const { lease } = await import("../src/hosted/tenant.ts");
const { access, read } = await import("../src/hosted/db.ts");
const { student } = await import("../src/hosted/student.ts");
const { stores } = await import("../src/server/index.ts");
const chatsRoute = await import("../app/api/chats/route.ts");
const { ServerEventsProvider } = await import("../components/server-events.tsx");
const { SessionKeepContext, HostedSessionControls, countdownDays, countdownText } = await import("../components/hosted-session-controls.tsx");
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

it("counts down from day 23, keeps and unkeeps through the pin route, and exports the session", async () => {
	const id = await as(() => stores.chatStore.createChat("Light and colour").id);
	// Day 10 of inactivity: Keep and Export, no countdown yet.
	await activity(id, Date.now() - 10 * DAY);
	let view = await mount(<HostedSessionControls chatId={id} />);
	await until("the controls", () => !!view.host.querySelector('[data-testid="session-pin"]'));
	assert.equal(view.host.querySelector('[data-testid="session-countdown"]'), null);
	assert.equal(view.host.querySelector('[data-testid="session-pin"]')!.getAttribute("aria-pressed"), "false");
	await view.unmount();

	// Day 25: five days left.
	await activity(id, Date.now() - 25 * DAY);
	view = await mount(<HostedSessionControls chatId={id} />);
	await until("the countdown", () => view.host.querySelector('[data-testid="session-countdown"] span')?.textContent === "Deletes in 5 days");

	await act(async () => { view.host.querySelector<HTMLElement>('[data-testid="session-pin"]')!.click(); });
	await until("kept", () => view.host.querySelector('[data-testid="session-pin"]')?.getAttribute("aria-pressed") === "true");
	assert.equal(view.host.querySelector('[data-testid="session-countdown"]'), null);
	assert.match(text(), /Kept\. This session will not be deleted\./);
	assert.equal(await as(() => access(db => db.prepare("SELECT pinned FROM records WHERE id=?").get("chat:" + id)?.pinned)), 1);
	assert.ok(requests.includes(`PUT /api/hosted/sessions/${id}/pin`));

	await act(async () => { view.host.querySelector<HTMLElement>('[data-testid="session-pin"]')!.click(); });
	await until("unkept", () => view.host.querySelector('[data-testid="session-pin"]')?.getAttribute("aria-pressed") === "false");
	assert.equal(view.host.querySelector('[data-testid="session-countdown"] span')?.textContent, "Deletes in 5 days");

	await act(async () => { view.host.querySelector<HTMLElement>('[data-testid="session-export"]')!.click(); });
	assert.deepEqual(downloads, [`/api/chats/${id}/markdown`]);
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
	assert.match(text(), /notes\.md.*Read and ready\. The original file has been deleted\./);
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
		assert.match(text(), /The upload didn't work/);
		assert.doesNotMatch(text(), /private proxy detail/);
	} finally { await view.unmount(); }
});

it("a late pre-pin refresh cannot undo confirmation and failed pins never announce exceptions", async () => {
	const initial = { pinned: false, expiresAt: null, warnAt: null };
	const late = Promise.withResolvers<typeof initial>();
	let refresh!: () => void;
	let reads = 0;
	const view = await mount(<ServerEventsProvider connect={() => ({ ...quiet, onOpen(fn) { refresh = fn; } })}>
		<SessionKeepContext.Provider value={{
			read: async () => ++reads === 1 ? initial : late.promise,
			async setPinned(_, pinned) {
				if (!pinned) throw new Error("private proxy detail");
				return { ...initial, pinned };
			},
			exportSession() {},
		}}>
			<HostedSessionControls chatId="late" />
		</SessionKeepContext.Provider>
	</ServerEventsProvider>);
	try {
		const pin = view.host.querySelector<HTMLButtonElement>('[data-testid="session-pin"]')!;
		await act(async () => refresh());
		assert.equal(reads, 2);
		await act(async () => pin.click());
		await act(async () => late.resolve(initial));
		assert.equal(pin.getAttribute("aria-pressed"), "true");
		await act(async () => pin.click());
		assert.match(text(), /could not be updated/);
		assert.doesNotMatch(text(), /private proxy detail/);
	} finally { await view.unmount(); }
});
