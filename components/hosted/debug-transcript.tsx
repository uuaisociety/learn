"use client";

/** Debug mode: change, remove or rewind what the tutor will see next. Nothing is saved until "Save for later turns". */
import { useCallback, useEffect, useState } from "react";
import { useServerEvent } from "@/components/server-events";
import { Button } from "@/components/ui/button";
import { messageText, type CallDetail, type Transcript, type TranscriptMessage } from "@/lib/hosted-debug";
import { debugApi } from "./debug-api";

type Part = { type?: string; text?: string };
const names: Record<string, string> = { user: "Student", assistant: "Tutor", toolResult: "Tool result", custom: "Card" };
const when = (at: number) => new Date(at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit" });
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

export function TranscriptEditor({ chatId, latest }: { chatId: string; /** The newest tutor call, whose system prompt is the one in use. */ latest?: string }) {
	const path = `sessions/${chatId}/transcript`;
	const [data, setData] = useState<Transcript | null>(null);
	const [edits, setEdits] = useState<ReadonlyMap<string, TranscriptMessage>>(new Map());
	const [removed, setRemoved] = useState<ReadonlySet<string>>(new Set());
	const [cut, setCut] = useState<string | null>(null);
	const [editing, setEditing] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const [note, setNote] = useState("");
	const [stale, setStale] = useState(false);

	const show = useCallback((next: Transcript) => {
		setData(next); setEdits(new Map()); setRemoved(new Set()); setCut(null); setEditing(null); setStale(false); setError("");
	}, []);
	const load = useCallback(() => debugApi<Transcript>(path).then(show, (failure: Error) => setError(failure.message)), [path, show]);
	useEffect(() => { void load(); }, [load]);

	const dirty = edits.size > 0 || removed.size > 0 || cut !== null;
	// Never throw away edits because the session moved on. Saving would be refused anyway, so say it.
	const moved = ({ chatId: id }: { chatId: string }) => { if (id === chatId) { if (dirty || editing) setStale(true); else void load(); } };
	useServerEvent("turn-started", moved);
	useServerEvent("turn-settled", moved);
	useEffect(() => {
		if (!dirty) return;
		const stay = (event: BeforeUnloadEvent) => event.preventDefault();
		window.addEventListener("beforeunload", stay);
		return () => window.removeEventListener("beforeunload", stay);
	}, [dirty]);

	const change = async (body: object, done: string) => {
		setBusy(true); setNote(""); setError("");
		try { show(await debugApi<Transcript>(path, "PUT", { revision: data!.revision, ...body })); setNote(done); }
		catch (failure) { setError((failure as Error).message); }
		setBusy(false);
	};
	if (!data) return <main className="dbg-transcript">{error ? <p role="alert" className="dbg-bad">{error}</p> : <p className="dbg-quiet">Loading the transcript…</p>}</main>;

	const { messages, versions, running, prompt } = data;
	const cutAt = cut === null ? messages.length : messages.findIndex(message => message.id === cut);
	const kept = messages.filter((message, index) => index <= cutAt && !removed.has(message.id));
	const last = kept.findLast(message => message.role !== "custom");
	const save = () => change({ messages: kept.map(({ id }) => ({ id, ...(edits.has(id) && { message: edits.get(id) }) })) }, "Saved. The tutor sees this from the next turn.");
	const toggle = (id: string) => setRemoved(before => { const next = new Set(before); if (!next.delete(id)) next.add(id); return next; });

	return <main className="dbg-transcript">
		<div className="dbg-savebar">
			<div className="dbg-acts">
				<Button size="sm" disabled={!dirty || busy || running || editing !== null} onClick={() => void save()}>{busy ? "Saving…" : "Save for later turns"}</Button>
				<Button variant="outline" size="sm" disabled={!dirty || busy} onClick={() => { show(data); setNote(""); }}>Discard</Button>
				<Button variant="outline" size="sm" disabled={!versions.length || dirty || busy || running} onClick={() => void change({ version: versions[0]!.id }, "The last change is undone.")}>Undo last change</Button>
				<a className="dbg-button" href={"/chat/" + chatId}>Open the session</a>
			</div>
			<p role="status" className="dbg-quiet">{running ? "The tutor is writing. You can save when it has finished."
				: dirty ? `${[edits.size && plural(edits.size, "edited message"), messages.length - kept.length && plural(messages.length - kept.length, "removed message")].filter(Boolean).join(", ")}, not saved yet.`
				: note || plural(versions.length, "saved version")}</p>
			{(last?.role === "user" || last?.role === "toolResult") && !running && <p className="dbg-quiet">The transcript ends before a reply, so the tutor starts writing as soon as you open the session.</p>}
			{stale && <p className="dbg-warn">The session has changed since you opened this page. <button type="button" onClick={() => void load()}>Reload and lose these edits</button></p>}
			{error && <p role="alert" className="dbg-bad">{error}</p>}
		</div>

		<ol className="dbg-messages">{messages.map((original, index) => {
			const message = edits.get(original.id) ?? original;
			const off = index > cutAt || removed.has(original.id);
			const who = names[original.role] ?? original.role;
			const tool = original.role === "toolResult" ? String(original.toolName) : original.role === "custom" ? String(original.customType) : "";
			return <li key={original.id} data-message={original.id} data-off={off || undefined}>
				<div><b>{who}</b>{tool && <small>{tool}</small>}{edits.has(original.id) && <small className="dbg-warn">Edited</small>}{off && <small>Removed</small>}</div>
				{editing === original.id ? <MessageEditor message={message} cancel={() => setEditing(null)} done={next => {
					setEdits(before => { const map = new Map(before); if (JSON.stringify(next) === JSON.stringify(original)) map.delete(original.id); else map.set(original.id, next); return map; });
					setEditing(null); setNote("");
				}} /> : <>
					<p className="dbg-words">{(messageText(message) || JSON.stringify(message.details ?? "")).slice(0, 1200)}</p>
					<div className="dbg-acts">
						{!off && original.role !== "custom" && <Button variant="outline" size="sm" disabled={editing !== null} aria-label={`Edit message ${index + 1}`} onClick={() => setEditing(original.id)}>Edit</Button>}
						{index <= cutAt && <Button variant="ghost" size="sm" disabled={editing !== null} aria-label={`${off ? "Keep" : "Remove"} message ${index + 1}`} onClick={() => toggle(original.id)}>{off ? "Keep" : "Remove"}</Button>}
					</div>
				</>}
				{index < messages.length - 1 && (index === cutAt
					? <p className="dbg-cut"><b>Rewind to here.</b> {plural(messages.length - 1 - index, "message")} below {messages.length - 2 === index ? "is" : "are"} removed, and the lesson plan goes back to how it was. The knowledge map stays as it is. <button type="button" onClick={() => setCut(null)}>Keep them</button></p>
					: index < cutAt && <button type="button" className="dbg-rewind" disabled={editing !== null} aria-label={`Rewind to after message ${index + 1}`} onClick={() => setCut(original.id)}>Rewind to here</button>)}
			</li>;
		})}</ol>

		<PromptEditor key={data.revision} prompt={prompt} latest={latest} disabled={dirty || busy || running}
			save={text => change({ prompt: text }, text === null ? "The usual system prompt is back." : "Saved. The tutor gets this system prompt from the next turn.")} />

		<section><h2>Saved versions</h2>
			{versions.length ? <ul className="dbg-versions">{versions.map(({ id, at, label, messages: count }) => <li key={id}>
				<span>{label}<small>{when(at)}, {plural(count, "message")}</small></span>
				<Button variant="outline" size="sm" disabled={dirty || busy || running} aria-label={`Go back to the version from ${when(at)}`} onClick={() => void change({ version: id }, "The session is back at that version.")}>Go back to this</Button>
			</li>)}</ul> : <p className="dbg-quiet">Every change saves the transcript as it was before it, here.</p>}
		</section>
	</main>;
}

function MessageEditor({ message, done, cancel }: { message: TranscriptMessage; done: (message: TranscriptMessage) => void; cancel: () => void }) {
	const plain = typeof message.content === "string";
	const parts = plain ? [{ type: "text", text: message.content as string }] : (Array.isArray(message.content) ? message.content : []) as Part[];
	const [texts, setTexts] = useState(() => parts.map(part => part.type === "text" ? part.text ?? "" : ""));
	const [json, setJson] = useState<string | null>(() => parts.some(part => part.type === "text") && message.role !== "custom" ? null : JSON.stringify(message, null, 2));
	const [error, setError] = useState("");
	const current = (): TranscriptMessage => plain ? { ...message, content: texts[0]! }
		: { ...message, content: parts.map((part, index) => part.type === "text" ? { ...part, text: texts[index] } : part) };
	const apply = () => {
		if (json === null) return done(current());
		try {
			const next = JSON.parse(json) as TranscriptMessage;
			if (!next || typeof next !== "object" || next.id !== message.id || next.role !== message.role) return setError("Keep the message’s id and role as they were.");
			done(next);
		} catch { setError("This is not valid JSON."); }
	};
	return <div className="dbg-edit">
		{json !== null ? <textarea aria-label="Message as JSON" value={json} spellCheck={false} rows={14} onChange={event => { setJson(event.target.value); setError(""); }} />
			: parts.map((part, index) => part.type === "text" && <textarea key={index} aria-label="Message text" value={texts[index]} rows={Math.min(16, Math.max(3, texts[index]!.split("\n").length + 1))}
				onChange={event => setTexts(before => before.map((text, i) => i === index ? event.target.value : text))} />)}
		{error && <p role="alert" className="dbg-bad">{error}</p>}
		<div className="dbg-acts">
			<Button size="sm" onClick={apply}>Done</Button>
			<Button variant="outline" size="sm" onClick={cancel}>Cancel</Button>
			{json === null && <Button variant="ghost" size="sm" onClick={() => setJson(JSON.stringify(current(), null, 2))}>Edit the whole message as JSON</Button>}
		</div>
	</div>;
}

function PromptEditor({ prompt, latest, disabled, save }: { prompt: string | null; latest?: string; disabled: boolean; save: (text: string | null) => void }) {
	const [text, setText] = useState<string | null>(null);
	const [error, setError] = useState("");
	const open = async () => {
		if (prompt !== null) return setText(prompt);
		if (!latest) return setText("");
		try { setText(messageText((await debugApi<CallDetail>("calls/" + latest)).messages[0])); }
		catch (failure) { setError((failure as Error).message); }
	};
	return <section><h2>System prompt for this session</h2>
		<p className="dbg-quiet">{prompt === null ? "The tutor gets the usual system prompt." : "The tutor gets your own system prompt."} Your own text replaces all of it, including the course text and the current stage of the lesson, which the app otherwise writes anew for every turn.</p>
		{text !== null && <textarea aria-label="System prompt" value={text} spellCheck={false} rows={18} onChange={event => setText(event.target.value)} />}
		{error && <p role="alert" className="dbg-bad">{error}</p>}
		<div className="dbg-acts">
			{text === null ? <Button variant="outline" size="sm" onClick={() => void open()}>{prompt === null ? "Replace the system prompt" : "Edit the system prompt"}</Button> : <>
				<Button size="sm" disabled={disabled || !text.trim() || text === prompt} onClick={() => save(text)}>Use for later turns</Button>
				<Button variant="outline" size="sm" onClick={() => setText(null)}>Cancel</Button></>}
			{prompt !== null && <Button variant="outline" size="sm" disabled={disabled} onClick={() => save(null)}>Go back to the usual prompt</Button>}
		</div>
	</section>;
}
