import type { MaterialFile, MaterialMessage, MaterialType, ShelfState } from "@/lib/hosted-materials";
import { MAX_MATERIAL_FILES } from "@/lib/hosted-materials";
import { hostedError } from "@/lib/hosted-errors";
import { typedFile, uploadFailure } from "@/components/hosted-upload";
import type { Picked } from "./materials-files";
import { postFile, type FileProgress } from "./post-file";

/** A chosen file on its way to the server, or the reason it did not get there. */
export interface LocalFile { key: string; name: string; state: "waiting" | "sending" | "failed"; progress?: FileProgress; message?: string; file?: File; tries?: number; /** The file itself is the problem, so sending it again can't work. */ final?: boolean }
export interface MaterialsView {
	shelf: ShelfState | null;
	error?: string;
	local: LocalFile[];
	/** This round of added files, also after the last one, until the student moves on. */
	batch: { done: number; total: number; failed: number; added: string[] } | null;
	/** Scanned pages being read now. */
	scanning: { done: number; total: number } | null;
	scanError?: string;
	answer: { text: string; activity?: string } | null;
	askError?: string;
	removed: MaterialFile | null;
	notice?: string;
}

class RequestFailure extends Error {
	constructor(message: string, readonly status: number, readonly reason?: unknown) { super(message); }
}
const code = (body: { error?: unknown } | null) => typeof body?.error === "object" && body.error && "code" in body.error ? String(body.error.code) : typeof body?.error === "string" ? body.error : "";
function failureOf(status: number, body: { error?: unknown } | null) {
	const reason = status === 423 ? "uuais_locked" : status === 401 ? "uuais_unauthenticated" : code(body);
	return new RequestFailure(hostedError(reason).message, status, body?.error);
}
async function call<T>(path: string, init?: RequestInit): Promise<T> {
	const response = await fetch("/api/hosted/" + path, { cache: "no-store", ...init });
	const body = response.status === 204 ? null : await response.json().catch(() => null);
	if (!response.ok) throw failureOf(response.status, body);
	return body as T;
}
const send = (method: string, body: unknown): RequestInit => ({ method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const message = (error: unknown) => error instanceof RequestFailure ? error.message : hostedError("app_unavailable").message;

function addFailure({ status, reason }: RequestFailure) {
	if (reason === "password") return "This PDF is password-protected. Remove the password and add it again.";
	if (reason === "too-many") return `A course can have ${MAX_MATERIAL_FILES} files. Remove some to add this one.`;
	if (reason === "busy") return "Many files are being read right now. Try again in a few minutes.";
	return uploadFailure(status, reason);
}

/** One course's materials in this tab. Outside React, so that files keep
 * being added while the student goes on to a lesson. */
export class MaterialsStore {
	view: MaterialsView = { shelf: null, local: [], batch: null, scanning: null, answer: null, removed: null };
	private listeners = new Set<() => void>();
	private removal?: { shelf: string; file: MaterialFile; before: MaterialFile[]; timer: ReturnType<typeof setTimeout> };
	private workers = 0;
	private loading?: Promise<void>;
	private sequence = 0;
	constructor(readonly ref: string) {}

	subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
	snapshot = () => this.view;
	private set(change: Partial<MaterialsView>) {
		this.view = { ...this.view, ...change };
		for (const listener of [...this.listeners]) listener();
	}
	/** Hide a file while its removal can still be undone. */
	private accept(shelf: ShelfState) {
		if (this.removal && this.removal.shelf !== shelf.id) { this.forgetRemoval(); this.set({ removed: null }); } // the course was removed elsewhere
		const gone = this.removal?.file.id;
		this.set({ shelf: gone ? { ...shelf, files: shelf.files.filter(file => file.id !== gone) } : shelf, error: undefined });
	}
	private patchFile(file: MaterialFile) {
		const { shelf } = this.view;
		if (shelf) this.accept({ ...shelf, files: shelf.files.some(f => f.id === file.id) ? shelf.files.map(f => f.id === file.id ? file : f) : [...shelf.files, file] });
	}
	private path = (rest = "") => `materials/${this.view.shelf!.id}${rest}`;

	load = () => this.loading ??= (async () => {
		try {
			this.accept(await call<ShelfState>("courses/materials", send("POST", { ref: this.ref })));
			if (await this.isAnswering()) void this.follow({ watch: true });
		} catch (error) { this.set({ error: message(error) }); }
		finally { delete this.loading; }
	})();
	private async isAnswering() {
		if (this.view.answer) return false;
		const shelf = await call<ShelfState>(this.path());
		if (shelf.answering !== undefined) this.set({ answer: { text: shelf.answering } });
		return shelf.answering !== undefined;
	}
	refresh = async (join = true) => {
		if (!this.view.shelf) return;
		const request = ++this.sequence;
		try {
			const shelf = await call<ShelfState>(this.path());
			// A late answer must not undo a newer change.
			if (request === this.sequence) this.accept({ ...shelf, messages: this.view.answer ? this.view.shelf.messages : shelf.messages });
			// Asked in another tab: show the same answer here.
			if (join && shelf.answering !== undefined && !this.view.answer) void this.follow({ watch: true });
		} catch (error) {
			// Six months passed, or the course was removed in another tab.
			if (error instanceof RequestFailure && error.status === 404) await this.load();
		}
	};

	// ── Adding ───────────────────────────────────────────────────────────────
	add(picked: Picked[], permitted: boolean) {
		const fresh = picked.map(({ file, name }): LocalFile => ({ key: crypto.randomUUID(), name, state: "waiting", file: new File([file], name, { type: typedFile(file).type }) }));
		if (!fresh.length) return;
		const { shelf, batch } = this.view;
		if (permitted && shelf) this.set({ shelf: { ...shelf, permitted: true } });
		const running = batch && batch.done < batch.total ? batch : { done: 0, total: 0, failed: 0, added: [] };
		this.set({ local: [...this.view.local, ...fresh], batch: { ...running, total: running.total + fresh.length }, scanError: undefined });
		// Two at a time: the server reads two files at once for everyone.
		while (this.workers < 2) { this.workers++; void this.work().finally(() => { this.workers--; }); }
	}
	private local(key: string, change: Partial<LocalFile> | null) {
		this.set({ local: this.view.local.flatMap(file => file.key !== key ? [file] : change ? [{ ...file, ...change }] : []) });
	}
	private async work() {
		for (;;) {
			const next = this.view.local.find(file => file.state === "waiting");
			if (!next) return;
			this.local(next.key, { state: "sending" });
			try {
				const form = new FormData();
				if (this.view.shelf!.permitted) form.set("permitted", "yes");
				form.set("file", next.file!);
				const { status, body } = await postFile("/api/hosted/" + this.path("/files"), form, progress => this.local(next.key, { progress }));
				if (status !== 201) throw failureOf(status, body);
				const saved = body as MaterialFile;
				++this.sequence;
				this.local(next.key, null);
				this.patchFile(saved);
				this.count({ added: saved.id });
			} catch (error) {
				const failure = error instanceof RequestFailure ? error : null;
				const tries = (next.tries ?? 0) + 1;
				if (failure?.reason === "busy" && tries < 60) {
					this.local(next.key, { state: "waiting", tries, progress: undefined });
					await new Promise(resolve => setTimeout(resolve, 5000));
					continue;
				}
				const text = failure ? addFailure(failure) : uploadFailure(0);
				this.count({ failed: 1 });
				this.local(next.key, { state: "failed", message: text, final: !!failure && [400, 413, 415].includes(failure.status) && code({ error: failure.reason }) !== "uuais_quota_storage" });
				// The rest would fail the same way. Say so at once.
				const rest = this.view.local.filter(file => file.state === "waiting").length;
				if (failure && ([401, 404, 423].includes(failure.status) || failure.reason === "too-many" || code({ error: failure.reason }) === "uuais_quota_storage")) {
					this.set({ local: this.view.local.map(file => file.state === "waiting" ? { ...file, state: "failed", message: text } : file) });
					this.count({ failed: rest });
				}
			}
		}
	}
	private count({ added, failed = 0 }: { added?: string; failed?: number }) {
		const { batch } = this.view;
		if (batch) this.set({ batch: { ...batch, done: Math.min(batch.total, batch.done + failed + (added ? 1 : 0)), failed: batch.failed + failed, added: added ? [...batch.added, added] : batch.added } });
	}
	/** The student has seen how it went. */
	settle = () => { const { batch } = this.view; if (batch && batch.done >= batch.total) this.set({ batch: null }); };
	retry(key: string) {
		const file = this.view.local.find(entry => entry.key === key);
		if (!file?.file) return;
		this.local(key, null);
		this.add([{ file: file.file, name: file.name }], false);
	}
	dismiss = (key: string) => this.local(key, null);

	// ── Scanned pages ────────────────────────────────────────────────────────
	async read(files: MaterialFile[]) {
		if (this.view.scanning) return;
		const queue = files.filter(file => file.scans && file.scans.read < file.scans.readable);
		const wanted = new Set(queue.map(file => file.id));
		const before = queue.reduce((sum, file) => sum + file.scans!.read, 0);
		const total = queue.reduce((sum, file) => sum + file.scans!.readable, 0) - before;
		if (!total) return;
		this.set({ scanning: { done: 0, total }, scanError: undefined });
		let over = false;
		const progress = () => {
			if (over) return; // a slow refresh can come back after the end
			const read = this.view.shelf!.files.reduce((sum, file) => sum + (wanted.has(file.id) ? file.scans!.read : 0), 0);
			this.set({ scanning: { done: Math.min(total, Math.max(this.view.scanning?.done ?? 0, read - before)), total } });
		};
		const timer = setInterval(() => void this.refresh().then(progress), 2500);
		try {
			for (const file of queue) {
				// A long file comes back in parts.
				for (let read = -1;;) {
					const saved = await call<MaterialFile>(this.path(`/files/${file.id}/read`), { method: "POST" });
					++this.sequence;
					this.patchFile(saved);
					progress();
					if (!saved.scans || saved.scans.read >= saved.scans.readable || saved.scans.read <= read) break;
					read = saved.scans.read;
				}
			}
		} catch (error) { this.set({ scanError: message(error) }); }
		over = true;
		clearInterval(timer);
		await this.refresh();
		this.set({ scanning: null });
	}
	async skip(files: MaterialFile[]) {
		try {
			for (const file of files) this.patchFile(await call<MaterialFile>(this.path(`/files/${file.id}/skip`), { method: "POST" }));
			this.set({ scanError: undefined });
		} catch (error) { this.set({ scanError: message(error) }); }
	}

	// ── Changing ─────────────────────────────────────────────────────────────
	async change(file: MaterialFile, change: { type?: MaterialType; name?: string }) {
		this.patchFile({ ...file, ...change });
		++this.sequence;
		try { this.patchFile(await call<MaterialFile>(this.path("/files/" + file.id), send("PATCH", change))); }
		catch (error) { this.patchFile(file); this.set({ notice: message(error) }); }
	}
	/** One type for several files. */
	async setType(files: MaterialFile[], type: MaterialType) {
		const chosen = new Set(files.map(file => file.id)), before = this.view.shelf!;
		++this.sequence;
		this.accept({ ...before, files: before.files.map(file => chosen.has(file.id) ? { ...file, type } : file) });
		try {
			await call(this.path("/files"), send("PATCH", { ids: [...chosen], type }));
			++this.sequence;
		} catch (error) {
			const old = new Map(files.map(file => [file.id, file.type])), shelf = this.view.shelf!;
			this.accept({ ...shelf, files: shelf.files.map(file => ({ ...file, type: old.get(file.id) ?? file.type })) });
			this.set({ notice: message(error) });
		}
	}
	/** Removal waits for the undo. Leaving the page completes it. */
	remove(file: MaterialFile) {
		this.finishRemoval();
		this.removal = { shelf: this.view.shelf!.id, file, before: this.view.shelf!.files, timer: setTimeout(this.finishRemoval, 6000) };
		window.addEventListener("pagehide", this.finishRemoval); // also from another page of the app
		this.set({ removed: file });
		this.accept(this.view.shelf!);
	}
	private forgetRemoval() {
		clearTimeout(this.removal?.timer);
		window.removeEventListener("pagehide", this.finishRemoval);
		delete this.removal;
	}
	undo = () => {
		if (!this.removal) return;
		const { file, before } = this.removal;
		this.forgetRemoval();
		const { files } = this.view.shelf!;
		// Back where it was, also when files were added meanwhile.
		const at = before.indexOf(file);
		this.set({ removed: null, shelf: { ...this.view.shelf!, files: [...files.slice(0, at), file, ...files.slice(at)] } });
		void this.refresh();
	};
	finishRemoval = () => {
		const { removal } = this;
		if (!removal) return;
		clearTimeout(removal.timer);
		window.removeEventListener("pagehide", this.finishRemoval);
		this.set({ removed: null });
		void call(`materials/${removal.shelf}/files/${removal.file.id}`, { method: "DELETE", keepalive: true })
			.catch(error => { if (!(error instanceof RequestFailure && error.status === 404)) this.set({ notice: `We couldn't remove ${removal.file.name}. ${message(error)}` }); })
			.finally(() => { if (this.removal === removal) delete this.removal; void this.refresh(); });
	};
	clearNotice = () => this.set({ notice: undefined });

	// ── Asking ───────────────────────────────────────────────────────────────
	/** False when the question was not taken, so the student keeps the text. */
	async ask(text: string) {
		const { shelf, answer } = this.view;
		if (!shelf || answer || !text.trim()) return false;
		const question: MaterialMessage = { id: crypto.randomUUID(), role: "user", text: text.trim(), at: new Date().toISOString() };
		this.set({ shelf: { ...shelf, messages: [...shelf.messages, question] } });
		return this.follow({ text });
	}
	retryAnswer = () => {
		const { shelf } = this.view;
		if (!shelf) return;
		if (shelf.messages.at(-1)?.role === "assistant") this.set({ shelf: { ...shelf, messages: shelf.messages.slice(0, -1) } });
		void this.follow({ retry: true });
	};
	stop = () => { void call(this.path("/stop"), { method: "POST" }).catch(() => {}); };
	private async follow(body: { text?: string; retry?: true; watch?: true }) {
		this.set({ answer: this.view.answer ?? { text: "" }, askError: undefined });
		let taken = false, busy = false;
		try {
			const response = await fetch("/api/hosted/" + this.path("/ask"), send("POST", body));
			if (!response.ok || !response.body) {
				if (body.watch) return true; // finished in the meantime
				busy = response.status === 409 && !body.retry;
				if (busy) return false; // another tab asked first: its answer shows here next
				throw new RequestFailure(hostedError(response.status === 423 ? "uuais_locked" : code(await response.json().catch(() => null))).message, response.status);
			}
			taken = true;
			const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
			for (let rest = "";;) {
				const { done, value } = await reader.read();
				if (done) break;
				const lines = (rest + value).split("\n");
				rest = lines.pop()!;
				for (const line of lines) {
					const event = JSON.parse(line) as { type: "text"; text: string } | { type: "activity"; text: string } | { type: "done"; message: MaterialMessage };
					if (event.type === "text") this.set({ answer: { text: event.text } });
					else if (event.type === "activity") this.set({ answer: { text: "", activity: event.text } });
					else this.set({ answer: null, shelf: { ...this.view.shelf!, messages: [...this.view.shelf!.messages, event.message] } });
				}
			}
		} catch (error) { this.set({ askError: message(error) }); }
		finally {
			this.set({ answer: null });
			await this.refresh(busy);
		}
		return taken;
	}
}

const stores = new Map<string, MaterialsStore>();
export function materialsStore(ref: string) {
	let store = stores.get(ref);
	if (!store) stores.set(ref, store = new MaterialsStore(ref));
	return store;
}
export const pageOf = <T,>(shelf: string, file: string, page: number, signal?: AbortSignal) =>
	call<T>(`materials/${shelf}/files/${file}/pages/${page}`, { signal });
export const coursesCall = <T,>(operation: string, body: object, signal?: AbortSignal) => call<T>("courses/" + operation, { ...send("POST", body), signal });
