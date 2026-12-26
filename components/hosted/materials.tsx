"use client";

/** Course materials: the page for one course's files, and the same pieces in a
 * lesson. The student may never have used an AI tool, so every state says what
 * happens next, and nothing needs a word written to the assistant. */
import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { ArrowUpIcon, CheckIcon, ChevronLeftIcon, ChevronRightIcon, FileTextIcon, FolderOpenIcon, PaperclipIcon, PlusIcon, SquareIcon, TriangleAlertIcon, XIcon } from "lucide-react";
import { MessageResponse } from "@/components/ai-elements/message";
import { HostDialog } from "@/components/host-dialog";
import { useServerEvent } from "@/components/server-events";
import { Button } from "@/components/ui/button";
import { hostedError } from "@/lib/hosted-errors";
import {
	MATERIAL_TYPES, materialCounts, MATERIALS_LINK, TYPE_LABELS, unreadPages, usable,
	type MaterialFile, type MaterialMessage, type MaterialPageView, type MaterialType, type SessionMaterials, type ShelfSummary,
} from "@/lib/hosted-materials";
import { SCAN_PAGE_COST_USD } from "@/lib/hosted-upload";
import { OpenMaterial, type Opener } from "./material-links";
import { ACCEPTED_MATERIALS, choose, type Choice } from "./materials-files";
import { coursesCall, materialsStore, pageOf, type LocalFile, type MaterialsStore } from "./materials-store";
import { progressText } from "./post-file";
import { ProgressBar } from "./progress-bar";
import { readUsage } from "./sidebar-tools";

const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;
export const PERMISSION = "I have permission to upload these files, share them and have them used by an AI.";

/** Client navigation keeps the course out of URLs the server sees. */
export function openMaterials(ref: string, push: (path: string) => void) {
	// The courses page, when it is open, switches by itself.
	if (window.dispatchEvent(new CustomEvent("uuais-materials", { detail: ref, cancelable: true }))) push("/courses" + MATERIALS_LINK + encodeURIComponent(ref));
}

function useMaterials(ref: string) {
	const store = materialsStore(ref);
	const view = useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
	useEffect(() => { void store.load(); }, [store]);
	useServerEvent("plugin-message", event => { if (event.pluginId === "course-selector" && event.topic === "changed") void store.refresh(); });
	return { store, view };
}

// ── Choosing files ───────────────────────────────────────────────────────────

/** Pick or drop. The first files of a course need a yes about permission. */
function useChooser(store: MaterialsStore) {
	const [choice, setChoice] = useState<Choice & { id?: string } | null>(null);
	const [opening, setOpening] = useState(false);
	const input = useRef<HTMLInputElement>(null);
	const take = useCallback(async (files: File[]) => {
		if (!files.length) return;
		setOpening(true);
		try {
			const { shelf, local } = store.view;
			const next = await choose(files, [...shelf?.files ?? [], ...local.filter(file => file.state !== "failed")].map(file => file.name));
			if (store.view.shelf?.permitted && next.files.length && !next.leftOut.length) store.add(next.files, true);
			else setChoice({ ...next, id: crypto.randomUUID() }); // a new selection asks again
		} finally { setOpening(false); }
	}, [store]);
	const picker = <input ref={input} type="file" multiple hidden accept={ACCEPTED_MATERIALS} data-testid="materials-input"
		onChange={event => { const files = [...event.currentTarget.files ?? []]; event.currentTarget.value = ""; void take(files); }} />;
	return { choice, setChoice, opening, take, picker, pick: () => input.current?.click() };
}
type Chooser = ReturnType<typeof useChooser>;

function LeftOut({ files }: { files: Choice["leftOut"] }) {
	const reasons = new Map<string, Choice["leftOut"]>();
	for (const file of files) {
		const same = reasons.get(file.why);
		if (same) same.push(file); else reasons.set(file.why, [file]);
	}
	return <div className="mat-left" role="status">
		<b>{count(files.length, "file")} can&apos;t be added</b>
		<ul>{[...reasons].map(([why, list]) => <li key={why}>{why}: {list.slice(0, 4).map(file => file.name).join(", ")}{list.length > 4 && ` and ${list.length - 4} more`}</li>)}</ul>
	</div>;
}

function Confirm({ store, chooser: { choice, setChoice, pick } }: { store: MaterialsStore; chooser: Chooser }) {
	const permitted = !!store.view.shelf?.permitted;
	const [ok, setOk] = useState(permitted);
	const heading = useRef<HTMLHeadingElement>(null);
	useEffect(() => { heading.current?.focus(); }, []);
	const { files, leftOut } = choice!;
	const shown = files.slice(0, 12);
	return <section className="mat-panel" aria-label="Add files">
		<h2 ref={heading} tabIndex={-1}>{!files.length ? "These files can't be added" : permitted ? `Add ${count(files.length, "file")}` : `Before you add ${count(files.length, "file")}`}</h2>
		{files.length > 0 && <ul className="mat-names">{shown.map(({ name }) => <li key={name}>{name}</li>)}{files.length > shown.length && <li>and {files.length - shown.length} more</li>}</ul>}
		{leftOut.length > 0 && <LeftOut files={leftOut} />}
		{files.length > 0 && !permitted && <>
			<label className="mat-tick"><input type="checkbox" checked={ok} onChange={event => setOk(event.target.checked)} /><span>{PERMISSION}</span></label>
			<details>
				<summary>Not sure what&apos;s allowed?</summary>
				<ul>
					<li>Your own notes are fine.</li>
					<li>Old exams, slides and problem sheets: ask the teacher or the department first.</li>
					<li>Leave out textbooks, paid course packs and solution manuals.</li>
					<li>Leave out exams and assignments you&apos;re being graded on now.</li>
				</ul>
			</details>
		</>}
		<div className="mat-acts">
			{files.length > 0
				? <Button disabled={!ok} onClick={() => { store.add(files, true); setChoice(null); }}>Add {count(files.length, "file")}</Button>
				: <Button onClick={() => { setChoice(null); pick(); }}>Choose other files</Button>}
			<Button variant="ghost" onClick={() => setChoice(null)}>Cancel</Button>
		</div>
	</section>;
}

function DropZone({ chooser, compact }: { chooser: Chooser; compact?: boolean }) {
	return <div className="mat-drop">
		{!compact && <svg className="mat-sheets" viewBox="0 0 150 76" aria-hidden="true">
			<rect x="22" y="14" width="42" height="56" rx="4" transform="rotate(-9 43 42)" /><rect x="86" y="14" width="42" height="56" rx="4" transform="rotate(9 107 42)" />
			<rect x="52" y="6" width="46" height="62" rx="4" /><path d="M61 20h28M61 29h28M61 38h18" /><path className="mat-mark" d="M61 52l6 6 12-13" />
		</svg>}
		<h2>{compact ? "Choose old exams, problem sheets or notes" : "Show your tutor what this course looks like"}</h2>
		<p>{compact ? "Your tutor looks at them when it teaches you, so its questions match your course." : "Add old exams, problem sheets or notes. Your tutor looks at them when it teaches you, so its questions match your course."}</p>
		<Button size="lg" disabled={chooser.opening} onClick={chooser.pick}><PlusIcon aria-hidden />{chooser.opening ? "Opening…" : "Choose files"}</Button>
		<p className="mat-small">Or drop files here. PDF, images, text files or a .zip.</p>
		<p className="mat-small">Only upload material you have permission to upload, distribute and use with an AI.</p>
	</div>;
}

function useDrop(take: (files: File[]) => Promise<void>) {
	const [over, setOver] = useState(false);
	const depth = useRef(0);
	const files = (event: React.DragEvent) => event.dataTransfer.types.includes("Files");
	return { "data-over": over || undefined,
		onDragEnter: (event: React.DragEvent) => { if (files(event)) { event.preventDefault(); depth.current++; setOver(true); } },
		onDragOver: (event: React.DragEvent) => { if (files(event)) event.preventDefault(); },
		onDragLeave: (event: React.DragEvent) => { if (files(event) && --depth.current <= 0) { depth.current = 0; setOver(false); } },
		onDrop: (event: React.DragEvent) => {
			if (!files(event)) return;
			event.preventDefault();
			depth.current = 0;
			setOver(false);
			void take([...event.dataTransfer.files]);
		},
	};
}

// ── The list of files ────────────────────────────────────────────────────────

/** Says plainly when the tutor has no text from a file, or from some of its pages. */
export function textNote(file: MaterialFile): { title: string; details: string[]; waiting?: true } | null {
	const { scans, leftOut = 0, pages } = file;
	const unread = unreadPages(file);
	if (!unread) return null;
	const all = unread >= pages;
	const where = all ? "" : ` on ${unread} of ${pages} pages`;
	if (scans?.state === "waiting" && scans.read < scans.readable) return {
		title: `Text${where} not read yet`, details: [`${all && pages === 1 ? "It is a photo or scan" : "They are photos or scans"}.`], waiting: true };
	const pictures = scans ? scans.total - scans.read + (scans.blank ?? 0) : 0;
	const them = pictures === 1 ? "it" : "them";
	return {
		title: scans?.state === "skipped" ? `Text${where} was not read` : `Text${where} could not be read`,
		details: [
			...(pictures ? [`Your tutor can look at ${pictures === pages ? "the file" : count(pictures, "page")} as ${pictures === 1 ? "a picture" : "pictures"}, but can't search ${pictures === pages ? "it" : them}.`] : []),
			...(leftOut ? [`${count(leftOut, "page")} left out, so your tutor can't see ${leftOut === 1 ? "it" : "them"}. Split the PDF to add ${leftOut === 1 ? "it" : "them"}.`] : []),
		],
	};
}

const typeOptions = MATERIAL_TYPES.map(type => <option key={type} value={type}>{TYPE_LABELS[type]}</option>);

function FileRow({ store, file, open }: { store: MaterialsStore; file: MaterialFile; open: (file: string, page: number) => void }) {
	const [name, setName] = useState<string | null>(null);
	const save = () => {
		if (name?.trim() && name.trim() !== file.name) void store.change(file, { name: name.trim() });
		setName(null);
	};
	const { scans } = file;
	const note = textNote(file);
	const added = store.view.batch?.added.includes(file.id);
	return <li className="mat-file">
		{added ? <CheckIcon className="mat-ok" aria-hidden /> : <FileTextIcon aria-hidden />}
		<div>
			{name === null
				? <button type="button" className="mat-name" onClick={() => open(file.id, 1)} title="See what your tutor sees">{file.name}</button>
				: <input autoFocus aria-label="File name" value={name} maxLength={160} onChange={event => setName(event.target.value)} onBlur={save}
					onKeyDown={event => { if (event.key === "Enter") save(); if (event.key === "Escape") { event.stopPropagation(); setName(null); } }} />}
			<div className="mat-meta">
				<select aria-label={`Type of ${file.name}`} value={file.type} onChange={event => void store.change(file, { type: event.target.value as MaterialType })}>
					{typeOptions}
				</select>
				{added && <span className="mat-ok">Added</span>}
				<span>{count(file.pages, "page")}</span>
				<button type="button" className="mat-link" onClick={() => setName(file.name)}>Rename<span className="sr-only"> {file.name}</span></button>
			</div>
			{note && <div className="mat-unread" data-waiting={note.waiting}>
				<p><TriangleAlertIcon aria-hidden />{note.title}</p>
				{note.details.map(detail => <p key={detail} className="mat-note">{detail}</p>)}
			</div>}
			{scans?.state === "skipped" && scans.read < scans.readable && <button type="button" className="mat-link" disabled={!!store.view.scanning} onClick={() => void store.read([file])}>Read {scans.readable - scans.read === 1 ? "it" : "them"} now</button>}
		</div>
		<button type="button" className="mat-x" aria-label={`Remove ${file.name}`} onClick={() => store.remove(file)}><XIcon aria-hidden /></button>
	</li>;
}

function LocalRow({ store, file }: { store: MaterialsStore; file: LocalFile }) {
	const { text, share } = file.state === "sending" ? progressText(file.progress ?? { stage: "uploading", sent: 0 }, file.file?.size ?? 0)
		: { text: file.tries ? "Many files are being read right now. Trying again soon" : "Waiting" };
	return <li className="mat-file" data-state={file.state}>
		{file.state === "failed" ? <TriangleAlertIcon className="mat-bad" aria-hidden /> : <FileTextIcon aria-hidden />}
		<div>
			<span className="mat-name">{file.name}</span>
			{file.state === "failed"
				? <p className="mat-note mat-bad">{file.message}{!file.final && <>{" "}<button type="button" className="mat-link" onClick={() => store.retry(file.key)}>Try again</button></>}</p>
				: <><p className="mat-note mat-now"><span>{text}</span>{share !== undefined && <span>{Math.round(100 * share)}%</span>}</p>{file.state === "sending" && <ProgressBar share={share} />}</>}
		</div>
		{file.state === "failed" && <button type="button" className="mat-x" aria-label={`Dismiss ${file.name}`} onClick={() => store.dismiss(file.key)}><XIcon aria-hidden /></button>}
	</li>;
}

/** How far the whole round is, and how it went. Files already on their way count in part. */
function BatchCard({ store }: { store: MaterialsStore }) {
	const { batch, local } = store.view;
	if (!batch) return null;
	const { done, total, failed } = batch;
	if (done >= total) {
		const added = total - failed;
		return <div className="mat-scan mat-batch" role="status">
			<p className={failed ? undefined : "mat-ok"}><b>{failed ? `${added} of ${count(total, "file")} added.` : `${count(added, "file")} added.`}</b>{failed > 0 && ` ${count(failed, "file")} didn't work. See why in the list.`}</p>
		</div>;
	}
	// Sending is the first half of a file's way, reading the second.
	const under = local.reduce((sum, { state, progress }) => sum + (state !== "sending" || !progress ? 0
		: progress.stage === "uploading" ? progress.sent / 2 : .5 + (progress.stage === "reading" && progress.of ? progress.page! / progress.of / 2 : 0)), 0);
	return <div className="mat-scan mat-batch">
		<p role="status"><b>Adding your files:</b> {done} of {total} done</p>
		<ProgressBar share={Math.min(1, (done + under) / total)} />
	</div>;
}

/** Ticking files, to give them a type together. */
function SelectList({ store, files, done }: { store: MaterialsStore; files: MaterialFile[]; done: () => void }) {
	const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
	const [said, setSaid] = useState("");
	const chosen = files.filter(file => ticked.has(file.id));
	const all = chosen.length === files.length;
	const tick = (id: string) => setTicked(old => { const next = new Set(old); if (!next.delete(id)) next.add(id); return next; });
	return <>
		<div className="mat-head"><h2>{count(files.length, "file")}</h2><Button variant="outline" size="sm" onClick={done}>Done</Button></div>
		<div className="mat-tools">
			<label><input type="checkbox" checked={all} ref={box => { if (box) box.indeterminate = !all && chosen.length > 0; }} onChange={() => setTicked(new Set(all ? [] : files.map(file => file.id)))} />Select all</label>
			<span role="status">{said || `${chosen.length} selected`}</span>
			<select aria-label="Set the type of the selected files" value="" disabled={!chosen.length} onChange={event => {
				const type = event.target.value as MaterialType;
				void store.setType(chosen, type);
				setSaid(`${count(chosen.length, "file")} set to ${TYPE_LABELS[type]}`);
				setTicked(new Set());
			}}><option value="" disabled>Set type…</option>{typeOptions}</select>
		</div>
		<ul>{files.map(file => <li key={file.id} className="mat-file"><label className="mat-pick">
			<input type="checkbox" checked={ticked.has(file.id)} onChange={() => { setSaid(""); tick(file.id); }} />
			<span><span className="mat-name">{file.name}</span><span className="mat-note">{TYPE_LABELS[file.type]} · {count(file.pages, "page")}</span></span>
		</label></li>)}</ul>
	</>;
}

function FileList({ store, chooser, open }: { store: MaterialsStore; chooser: Chooser; open: (file: string, page: number) => void }) {
	const { shelf, local } = store.view;
	const files = shelf!.files;
	const [selecting, setSelecting] = useState(false);
	useEffect(() => store.settle, [store]); // the result has been seen once the list is left
	if (selecting && files.length) return <SelectList store={store} files={files} done={() => setSelecting(false)} />;
	return <>
		<div className="mat-head"><h2>{count(files.length + local.filter(file => file.state !== "failed").length, "file")}</h2><div>
			{files.length > 1 && <Button variant="ghost" size="sm" onClick={() => setSelecting(true)}>Select</Button>}
			<Button variant="outline" size="sm" disabled={chooser.opening} onClick={chooser.pick}><PlusIcon aria-hidden />{chooser.opening ? "Opening…" : "Add files"}</Button>
		</div></div>
		<BatchCard store={store} />
		<ul>{files.map(file => <FileRow key={file.id} store={store} file={file} open={open} />)}{local.map(file => <LocalRow key={file.key} store={store} file={file} />)}</ul>
		<p className="mat-keep">Only you can see these files. When your tutor opens one, the text goes to an AI service that doesn&apos;t store it. Files are deleted if you don&apos;t study this course for 6 months.</p>
		<p className="mat-keep">Only upload material you have permission to upload, distribute and use with an AI.</p>
	</>;
}

/** Scanned pages cost a little, so they wait for a yes. */
function ScanCard({ store }: { store: MaterialsStore }) {
	const { shelf, scanning, scanError } = store.view;
	const waiting = shelf!.files.filter(file => file.scans?.state === "waiting" && file.scans.read < file.scans.readable);
	const pages = waiting.reduce((sum, file) => sum + file.scans!.readable - file.scans!.read, 0);
	const asking = pages > 0;
	const [limit, setLimit] = useState<number | null>(null);
	useEffect(() => {
		if (!asking) return;
		const controller = new AbortController();
		void readUsage(controller.signal).then(usage => {
			if (usage.kind === "ok" && usage.source === "uuais" && (!usage.reset || usage.reset === "weekly") && usage.limitUsd) setLimit(usage.limitUsd);
		}, () => {});
		return () => controller.abort();
	}, [asking]);
	if (scanning) return <div className="mat-scan" role="status">
		<p><b>Reading the scanned pages.</b> {scanning.done} of {scanning.total} done. You can go to other pages here, but keep this tab open.</p>
		<ProgressBar share={scanning.done / scanning.total} />
	</div>;
	if (!pages) return null;
	const share = limit && pages * SCAN_PAGE_COST_USD * 100 / limit;
	const time = pages < 30 ? `${pages * 2} seconds` : count(Math.ceil(pages * 2 / 60), "minute");
	const one = pages === 1;
	return <div className="mat-scan" role="group" aria-label="Scanned pages">
		{scanError && <p role="alert" className="mat-bad">{scanError}</p>}
		<p><b>{count(pages, "page")} {one ? "is a photo or scan" : "are photos or scans"}.</b> To use {one ? "it" : "them"}, your tutor has to read the text from the picture{!one && "s"}. That takes about {time}{share ? ` and uses ${share < 1 ? "less than 1%" : `about ${Math.round(share)}%`} of your weekly AI allowance` : ""}.</p>
		<div className="mat-acts"><Button size="sm" onClick={() => void store.read(waiting)}>{scanError ? "Try again" : `Read ${count(pages, "page")}`}</Button>
			<Button size="sm" variant="ghost" onClick={() => void store.skip(waiting)}>Skip</Button></div>
	</div>;
}

// ── A page of a file ─────────────────────────────────────────────────────────

function Viewer({ shelf, file, page, name, close, go }: {
	shelf: string; file: string; page: number; name?: string; close: () => void; go: (page: number) => void;
}) {
	const [data, setData] = useState<{ view?: MaterialPageView; error?: string }>({});
	const heading = useRef<HTMLHeadingElement>(null);
	const scroller = useRef<HTMLDivElement>(null);
	useEffect(() => {
		const controller = new AbortController();
		setData(old => old.view ? { view: old.view } : {});
		pageOf<MaterialPageView>(shelf, file, page, controller.signal).then(view => { setData({ view }); scroller.current?.scrollTo?.({ top: 0 }); },
			error => { if (!controller.signal.aborted) setData({ error: "status" in error && error.status === 404 ? "This file or page is no longer here." : hostedError("").message }); });
		return () => controller.abort();
	}, [shelf, file, page]);
	const { view, error } = data;
	const title = name ?? view?.name ?? "Course material";
	return <HostDialog open tabs plainBackdrop onClose={close} headingRef={heading} initialFocusRef={heading} aria-label={title}
		backdropProps={{ className: "mat-backdrop" }} frame={<div tabIndex={-1} className="mat-view" />}>
		<header><h2 ref={heading} tabIndex={-1}>{title}</h2><button type="button" className="mat-x" aria-label="Close" onClick={close}><XIcon aria-hidden /></button></header>
		<div ref={scroller} className="mat-page" tabIndex={0} role="region" aria-label={`Page ${page}`}>
			{error ? <p role="alert">{error}</p> : !view ? <p role="status">Opening…</p> : <>
				<p className="mat-label">What your tutor sees on this page</p>
				{view.image && (view.unread || view.figure) && <img src={view.image} alt={`Page ${view.page} of ${title}`} />}
				{view.text && <div className="mat-sheet"><MessageResponse>{view.text}</MessageResponse></div>}
				{view.unread && <p className="mat-note">This page is a picture. Your tutor can look at it, but can&apos;t search it.</p>}
				{view.leftOut && <p className="mat-note">This page could not be kept, so your tutor can&apos;t see it.</p>}
				{!view.text && !view.image && !view.leftOut && <p className="mat-note">This page is empty.</p>}
				{view.scan && !view.unread && <>
					<p className="mat-note">Read from a scan, so check formulas against the original.</p>
					{view.image && <details><summary>Show the original page</summary><img src={view.image} alt={`Original of page ${view.page}`} /></details>}
				</>}
			</>}
		</div>
		{view && <footer>
			<button type="button" className="mat-x" aria-label="Previous page" disabled={page <= 1} onClick={() => go(page - 1)}><ChevronLeftIcon aria-hidden /></button>
			<span aria-live="polite">Page {page} of {view.pages}</span>
			<button type="button" className="mat-x" aria-label="Next page" disabled={page >= view.pages} onClick={() => go(page + 1)}><ChevronRightIcon aria-hidden /></button>
		</footer>}
	</HostDialog>;
}

/** Wraps a lesson, so links to files in it open here. */
export function LessonMaterials({ chatId, children }: { chatId: string; children: ReactNode }) {
	const [opened, setOpened] = useState<{ shelf: string; file: string; page: number; name?: string } | null>(null);
	const open = useCallback<Opener>((file, page, name) => {
		void coursesCall<Partial<SessionMaterials>>("sessionMaterials", { sessionId: chatId }).then(({ shelf }) => {
			setOpened({ shelf: shelf ?? "00000000-0000-0000-0000-000000000000", file, page, name });
		}, () => {});
	}, [chatId]);
	return <OpenMaterial.Provider value={open}>
		{children}
		{opened && <Viewer {...opened} close={() => setOpened(null)} go={page => setOpened({ ...opened, page })} />}
	</OpenMaterial.Provider>;
}

// ── The page ─────────────────────────────────────────────────────────────────

function suggestions(files: MaterialFile[]) {
	const exams = files.filter(file => file.type === "exam").length;
	return [...(exams > 1 ? ["Which topics come up in every exam?"] : []), ...(exams ? ["How is the exam set up?"] : ["What do these files cover?"]), "What should I add?"];
}

function Message({ message, retry }: { message: MaterialMessage; retry?: () => void }) {
	if (message.role === "user") return <div className="mat-msg mat-me">{message.text}</div>;
	const failure = message.error ? hostedError(message.error) : null;
	return <div className="mat-msg">
		{message.text && <MessageResponse>{message.text}</MessageResponse>}
		{(failure || message.stopped) && <p role={failure ? "alert" : undefined} className="mat-note">{failure ? failure.message : "Stopped."}{" "}
			{retry && failure?.retryable !== false && <button type="button" className="mat-link" onClick={retry}>Try again</button>}</p>}
	</div>;
}

export function MaterialsPage({ course, start }: { course: string; start: (kind: "teaching" | "practice", exams: boolean) => void }) {
	const { store, view } = useMaterials(course);
	const chooser = useChooser(store);
	const drop = useDrop(chooser.take);
	const [tab, setTab] = useState<"ask" | "files">("ask");
	const [opened, setOpened] = useState<{ file: string; page: number } | null>(null);
	const [draft, setDraft] = useState("");
	const scroller = useRef<HTMLDivElement>(null);
	const tabs = useId();
	const { shelf, local, batch, answer, removed } = view;
	const open = useCallback<Opener>((file, page) => setOpened({ file, page }), []);
	const messages = shelf?.messages.length ?? 0;
	useEffect(() => { // follow the conversation, but stay at the top of an untouched page
		if (messages || answer) scroller.current?.scrollTo?.({ top: scroller.current.scrollHeight });
	}, [messages, answer?.text, answer?.activity]);
	useEffect(() => { if (chooser.choice) setTab("ask"); }, [chooser.choice]);
	const ready = useMemo(() => shelf?.files.filter(usable) ?? [], [shelf]);
	const unread = useMemo(() => shelf?.files.filter(file => { const note = textNote(file); return note && !note.waiting; }) ?? [], [shelf]);
	if (!shelf) return <div className="uuais-materials"><div className="mat-scroll">{view.error
		? <div role="alert" className="mat-msg"><p>{view.error}</p><div className="mat-acts"><Button variant="outline" onClick={() => void store.load()}>Try again</Button></div></div>
		: <p role="status" className="mat-msg mat-note">Opening your course materials…</p>}</div></div>;

	const has = shelf.files.length > 0 || local.length > 0;
	const busy = local.some(file => file.state !== "failed");
	const ask = (text: string) => {
		setDraft("");
		void store.ask(text).then(sent => { if (!sent) setDraft(current => current || text); });
	};
	const exams = ready.some(file => file.type === "exam");
	const last = shelf.messages.at(-1);
	const waiting = ready.some(file => file.scans?.state === "waiting" && file.scans.read < file.scans.readable);
	return <OpenMaterial.Provider value={open}><div className="uuais-materials" data-hosted-course="" data-has={has || undefined} data-tab={tab} {...drop}>
		{chooser.picker}
		{has && <div className="mat-tabs" role="tablist" aria-label="Course materials">
			{(["ask", "files"] as const).map(name => <button key={name} type="button" role="tab" id={`${tabs}-${name}`} aria-controls={`${tabs}-${name}-panel`} aria-selected={tab === name} onClick={() => setTab(name)}>
				{name === "ask" ? "Ask" : `Files (${shelf.files.length + local.filter(file => file.state !== "failed").length})`}</button>)}
		</div>}
		<section className="mat-talk" id={`${tabs}-ask-panel`} aria-label="Ask about your files">
			<div ref={scroller} className="mat-scroll">
				{chooser.choice ? <Confirm key={chooser.choice.id} store={store} chooser={chooser} /> : !has ? <>
					<DropZone chooser={chooser} />
					<ul className="mat-helps">
						<li><b>Old exams</b><span>Help the most. Two or three is plenty.</span></li><li><b>Problem sheets</b><span>Show the level of the exercises.</span></li>
						<li><b>Lecture notes</b><span>Show the words and symbols your teacher uses.</span></li><li><b>Formula sheet</b><span>Shows what you can look up in the exam.</span></li>
					</ul>
					<p className="mat-note">Only you can see these files. No files? That&apos;s fine, your tutor also works from the syllabus.</p>
				</> : <>
					{busy ? <div className="mat-msg"><p>Adding your files. {batch?.done ?? 0} of {batch?.total ?? local.length} done.</p><div className="mat-narrow"><BatchCard store={store} /></div></div> : <ScanCard store={store} />}
					{!busy && ready.length > 0 && <div className="mat-msg">
						<p><b>Your tutor can now use {count(ready.length, "file")}:</b> {materialCounts(ready)}.</p>
						<p>It opens them when they help, for example to write a question like the ones on your exam. You don&apos;t need to mention them.</p>
						{unread.length > 0 && <p className="mat-unread"><TriangleAlertIcon aria-hidden /><span>{unread.length === 1 ? `Not all text was read from ${unread[0]!.name}.` : `Not all text was read from ${count(unread.length, "file")}.`} See the {unread.length === 1 ? "note" : "notes"} in the file list.</span></p>}
						<div className="mat-acts">
							<Button size="sm" variant={waiting ? "outline" : "default"} onClick={() => start("teaching", exams)}>Start a lesson</Button>
							<Button size="sm" variant="outline" onClick={() => start("practice", exams)}>{exams ? "Practise exam questions" : "Practise"}</Button>
						</div>
					</div>}
					{!busy && !ready.length && <p className="mat-msg">None of these files could be read. Check the notes next to each file, or add others.</p>}
					{shelf.messages.map(message => <Message key={message.id} message={message} retry={message === last && !answer ? store.retryAnswer : undefined} />)}
					{answer && <div className="mat-msg" aria-busy="true">
						{answer.text ? <MessageResponse streaming>{answer.text}</MessageResponse>
							: <p role="status" className="mat-note mat-working"><i /><i /><i />{answer.activity ?? "Thinking"}…</p>}
					</div>}
					{view.askError && !answer && <p role="alert" className="mat-msg mat-bad">{view.askError}</p>}
					{!busy && !answer && ready.length > 0 && !messages && <div className="mat-msg">
						<p className="mat-note">Or ask about the files:</p>
						<div className="mat-acts">{suggestions(ready).map(text => <Button key={text} size="sm" variant="outline" onClick={() => ask(text)}>{text}</Button>)}</div>
					</div>}
				</>}
			</div>
			{has && !chooser.choice && <form className="mat-ask" onSubmit={event => { event.preventDefault(); if (!answer) ask(draft); }}>
				<button type="button" className="mat-x" aria-label="Add files" onClick={chooser.pick}><PaperclipIcon aria-hidden /></button>
				<textarea rows={1} aria-label="Ask about your files" placeholder="Ask about your files" value={draft} maxLength={8000} onChange={event => setDraft(event.target.value)}
					onKeyDown={event => { if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); if (!answer) ask(draft); } }} />
				{answer ? <button type="button" className="mat-x mat-go" aria-label="Stop" onClick={store.stop}><SquareIcon aria-hidden /></button>
					: <button className="mat-x mat-go" aria-label="Send" disabled={!draft.trim() || !ready.length}><ArrowUpIcon aria-hidden /></button>}
			</form>}
		</section>
		{has && <aside className="mat-files" id={`${tabs}-files-panel`} aria-label="Files"><FileList store={store} chooser={chooser} open={open} /></aside>}
		{(removed || view.notice) && <div className="mat-toast" role="status">
			{view.notice ? <>{view.notice}<button type="button" onClick={store.clearNotice}>OK</button></> : <>File removed<button type="button" onClick={store.undo}>Undo</button></>}
		</div>}
		{opened && <Viewer shelf={shelf.id} {...opened} name={shelf.files.find(file => file.id === opened.file)?.name} close={() => setOpened(null)} go={page => setOpened({ ...opened, page })} />}
	</div></OpenMaterial.Provider>;
}

// ── In a lesson ──────────────────────────────────────────────────────────────

/** Adding files without leaving the lesson, from the tutor's question or from
 * a file attached to a message. */
export function AddMaterialsDialog({ chatId, files, onClose, onDone }: { chatId: string; files?: File[]; onClose: () => void; onDone: () => void }) {
	const [course, setCourse] = useState<SessionMaterials | null>(null);
	const [error, setError] = useState("");
	const load = useCallback(() => {
		setError("");
		coursesCall<Partial<SessionMaterials>>("sessionMaterials", { sessionId: chatId }).then(
			found => found.ref ? setCourse(found as SessionMaterials) : setError("This lesson isn't about one of your courses, so it has no course materials."),
			failure => setError(failure instanceof Error ? failure.message : hostedError("").message));
	}, [chatId]);
	useEffect(load, [load]);
	return <HostDialog open tabs onClose={onClose} aria-label="Course materials" backdropProps={{ className: "mat-backdrop mat-center" }} frame={<div tabIndex={-1} className="mat-dialog" />}>
		<header><h2>Course materials{course && <span>{course.code}</span>}</h2><button type="button" className="mat-x" aria-label="Close" onClick={onClose}><XIcon aria-hidden /></button></header>
		{course ? <DialogBody course={course.ref} files={files} onDone={onDone} />
			: <div className="mat-body">{error ? <><p role="alert">{error}</p><div className="mat-acts"><Button variant="outline" onClick={load}>Try again</Button></div></> : <p role="status">Opening…</p>}</div>}
	</HostDialog>;
}

function DialogBody({ course, files, onDone }: { course: string; files?: File[]; onDone: () => void }) {
	const { store, view } = useMaterials(course);
	const chooser = useChooser(store);
	const drop = useDrop(chooser.take);
	const [opened, setOpened] = useState<{ file: string; page: number } | null>(null);
	const taken = useRef(false);
	const { shelf, local } = view;
	useEffect(() => {
		if (!files || !shelf || taken.current) return;
		taken.current = true;
		void chooser.take(files);
	}, [files, shelf, chooser.take]);
	if (!shelf) return <div className="mat-body">{view.error ? <p role="alert">{view.error}</p> : <p role="status">Opening…</p>}</div>;
	const busy = local.some(file => file.state !== "failed");
	const has = shelf.files.length > 0 || local.length > 0;
	return <div className="mat-body" {...drop}>
		{chooser.picker}
		{chooser.choice ? <Confirm key={chooser.choice.id} store={store} chooser={chooser} />
			: !has ? <><DropZone chooser={chooser} compact /><p className="mat-note">Your lesson waits while you do this.</p></>
				: <>{!busy && <ScanCard store={store} />}<FileList store={store} chooser={chooser} open={(file, page) => setOpened({ file, page })} /></>}
		{!chooser.choice && <div className="mat-acts mat-foot">
			<Button variant={has ? "default" : "outline"} disabled={busy} onClick={onDone}>{busy ? "Adding your files…" : has ? "Continue the lesson" : "Continue without files"}</Button>
		</div>}
		{(view.removed || view.notice) && <div className="mat-toast" role="status">{view.notice ?? "File removed"}<button type="button" onClick={view.notice ? store.clearNotice : store.undo}>{view.notice ? "OK" : "Undo"}</button></div>}
		{opened && <Viewer shelf={shelf.id} {...opened} name={shelf.files.find(file => file.id === opened.file)?.name} close={() => setOpened(null)} go={page => setOpened({ ...opened, page })} />}
	</div>;
}

/** On the course page. */
export function MaterialsCard({ summary, open }: { summary?: ShelfSummary; open: () => void }) {
	return <section className="mat-card" aria-label="Course materials">
		<div>
			<b>Course materials</b>
			<p>{summary ? summary.summary ? `${summary.summary}. Your tutor uses them in this course.` : `${count(summary.files, "file")}.` : "Add an old exam or problem sheet, and your tutor can match the level of your course."}</p>
			{!!summary?.unread && <p className="mat-unread"><TriangleAlertIcon aria-hidden />{summary.unread === summary.files ? "The text has not been read." : `Not all text has been read from ${count(summary.unread, "file")}.`}</p>}
			{summary?.deletesAt && <p className="mat-warn">Deleted on {new Date(summary.deletesAt).toLocaleDateString("en-GB", { day: "numeric", month: "long", timeZone: "Europe/Stockholm" })} unless you study this course before then.</p>}
		</div>
		<Button variant="outline" onClick={open}>{summary ? <><FolderOpenIcon aria-hidden />Open</> : <><PlusIcon aria-hidden />Add materials</>}</Button>
	</section>;
}
