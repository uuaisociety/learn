"use client";

/**
 * Debug mode (docs/hosted/README.md): every recorded model call, what stands out in it, and
 * the same call again with changes. The transcript editor is debug-transcript.tsx.
 * Nothing here asks the server on a timer unless a call is running: an open page must let the
 * account lock itself and the server sleep.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { TopBar } from "@/components/top-bar";
import { useServerEvent, useServerResync } from "@/components/server-events";
import { Button } from "@/components/ui/button";
import {
	callName, EFFORTS, firstTokenMs, lineDiff, messageText, speed, totalMs, warnings,
	type CallDetail, type DebugCall, type DebugTurn, type Effort,
} from "@/lib/hosted-debug";
import { debugApi, usePart } from "./debug-api";
import { TranscriptEditor } from "./debug-transcript";

interface Calls { calls: DebugCall[]; turns: DebugTurn[]; title: string | null; chats: Record<string, string> }

const clock = (at: number) => new Date(at).toLocaleTimeString("en-GB", { hourCycle: "h23" });
const day = (at: number) => new Date(at).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
const seconds = (ms?: number) => ms === undefined ? "–" : ms < 1000 ? `${Math.max(0, Math.round(ms))} ms` : `${(ms / 1000).toFixed(1)} s`;
const number = (value?: number) => value === undefined ? "–" : value.toLocaleString("en-GB");
const money = (value?: number) => value === undefined ? "–" : "$" + value.toFixed(value < 0.01 ? 5 : 4);
const model = (name?: string) => name?.split("/").at(-1) ?? "No model";
const pretty = (value: unknown) => JSON.stringify(value, null, 2);
const plural = (count: number, word: string) => `${number(count)} ${word}${count === 1 ? "" : "s"}`;
const endings: Record<string, string> = { stop: "Finished", tool_calls: "Tool call", length: "Output limit", content_filter: "Content filter", error: "Error" };
const ending = (call: DebugCall) => call.state === "running" ? "Still running" : call.state === "cancelled" ? "Stopped" : call.finish ? endings[call.finish] ?? call.finish : call.state === "failed" ? "Failed" : "–";
const roles: Record<string, string> = { system: "System prompt", developer: "System prompt", user: "Student", assistant: "Tutor", tool: "Tool result" };
const roleName = (role: string) => roles[role] ?? role;
const isSystem = (role?: string) => role === "system" || role === "developer";
const systemText = (detail: CallDetail) => isSystem(detail.call.messages[0]?.role) ? messageText(detail.messages[0]) : "";

const figures: [string, (call: DebugCall) => string][] = [
	["First token", call => seconds(firstTokenMs(call))],
	["Total", call => seconds(totalMs(call))],
	["Speed", call => { const rate = speed(call); return rate === undefined ? "–" : `${rate.toFixed(0)} tokens/s`; }],
	["Cost", call => money(call.usage?.cost)],
	["Host", call => call.provider ?? "–"],
	["Input / cached", call => `${number(call.usage?.input)} / ${number(call.usage?.cached)}`],
	["Output / thinking", call => `${number(call.usage?.output)} / ${number(call.usage?.reasoning)}`],
	["Ended because", ending],
];

export function DebugPage({ chatId }: { chatId?: string }) {
	const [data, setData] = useState<Calls | null>(null);
	const [error, setError] = useState("");
	const [view, setView] = useState<"calls" | "transcript">("calls");
	const [picked, setPicked] = useState<string | null>(null);
	const [against, setAgainst] = useState<string | null>(null);
	const [kind, setKind] = useState("");
	const [odd, setOdd] = useState(false);
	const latest = useRef(0);
	const panel = useRef<HTMLElement>(null);

	const load = useCallback(async () => {
		const turn = ++latest.current;
		try {
			const next = await debugApi<Calls>("calls" + (chatId ? "?chat=" + encodeURIComponent(chatId) : ""));
			if (turn === latest.current) { setData(next); setError(""); }
		} catch (failure) { if (turn === latest.current) setError((failure as Error).message); }
	}, [chatId]);
	useEffect(() => {
		void load();
		const focus = () => { if (document.visibilityState === "visible") void load(); };
		window.addEventListener("focus", focus);
		return () => window.removeEventListener("focus", focus);
	}, [load]);
	const changed = ({ chatId: id }: { chatId: string }) => { if (!chatId || id === chatId) void load(); };
	useServerEvent("turn-started", changed);
	useServerEvent("turn-settled", changed);
	useServerResync(() => void load());
	const running = !!data?.calls.some(call => call.state === "running" && Date.now() - call.at < 10 * 60_000);
	useEffect(() => {
		if (!running) return;
		const timer = setInterval(() => { if (document.visibilityState === "visible") void load(); }, 1500);
		return () => clearInterval(timer);
	}, [running, load]);

	const all = useMemo(() => data?.calls ?? [], [data]);
	const found = useMemo(() => new Map(all.map(call => [call.id, warnings(call, all)])), [all]);
	const shown = all.filter(call => (!kind || callName(call) === kind) && (!odd || found.get(call.id)!.length));
	const call = all.find(entry => entry.id === picked) ?? shown[0];
	const pick = (id: string, other: string | null = null) => {
		setPicked(id); setAgainst(other); setView("calls");
		// On a phone the call is below the list.
		if (window.matchMedia?.("(max-width: 760px)").matches) requestAnimationFrame(() => panel.current?.scrollIntoView());
	};

	return <div data-page-frame="" className="uuais-debug flex h-dvh min-w-0 flex-col">
		<TopBar>
			<h1 className="shrink-0 font-title text-3xl tracking-tight">Debug</h1>
			{chatId
				// A full load: an open chat only ever adds to what it already shows.
				? <a className="dbg-session" href={"/chat/" + chatId}>{data?.title ?? "Open the session"}</a>
				: <span className="dbg-session">Every session</span>}
			<div className="min-w-0 flex-1" aria-hidden="true" />
			{chatId && <div className="dbg-switch" role="group" aria-label="View">
				<button type="button" aria-pressed={view === "calls"} onClick={() => setView("calls")}>Calls</button>
				<button type="button" aria-pressed={view === "transcript"} onClick={() => setView("transcript")}>Transcript</button>
			</div>}
		</TopBar>
		{chatId && view === "transcript" ? <TranscriptEditor chatId={chatId} latest={all.find(entry => entry.role === "tutor" && !entry.step && !entry.replayOf && isSystem(entry.messages[0]?.role))?.id} />
			: <div className="dbg-split">
				<nav aria-label="Recorded calls">
					<div className="dbg-filter">
						<select aria-label="Kind of call" value={kind} onChange={event => setKind(event.target.value)}>
							<option value="">All kinds</option>
							{[...new Set(all.map(callName))].sort().map(name => <option key={name}>{name}</option>)}
						</select>
						<Button variant="outline" size="sm" onClick={() => void load()}>Refresh</Button>
						{chatId && <a className="dbg-button" href={`/api/hosted/debug/sessions/${chatId}/export`} download>Export</a>}
						<label><input type="checkbox" checked={odd} onChange={event => setOdd(event.target.checked)} /> Only with warnings</label>
					</div>
					{error && <p role="alert" className="dbg-bad dbg-pad">{error}</p>}
					{data && !shown.length && <p className="dbg-quiet dbg-pad">{all.length ? "No call matches." : "Nothing is recorded yet. Send a message in a session, and its calls show up here."}</p>}
					<ol>{shown.map(entry => {
						const count = found.get(entry.id)!.length;
						return <li key={entry.id}><button type="button" data-call={entry.id} aria-current={entry.id === call?.id || undefined} onClick={() => pick(entry.id)}>
							<span><b>{callName(entry)}</b><time dateTime={new Date(entry.at).toISOString()}>{day(entry.at) === day(Date.now()) ? "" : day(entry.at) + " "}{clock(entry.at)}</time></span>
							<span className="dbg-quiet">{entry.role === "safety" ? "Checked by the gateway" : model(entry.model)}, {entry.state === "running" ? "running" : seconds(totalMs(entry))}</span>
							{!chatId && entry.chatId && <span className="dbg-quiet">{data!.chats[entry.chatId] ?? "A session"}</span>}
							{entry.replayOf && <span className="dbg-quiet">Run again from here</span>}
							{count > 0 && <span className="dbg-warn">{plural(count, "warning")}</span>}
						</button></li>;
					})}</ol>
				</nav>
				<main ref={panel}>
					{call ? <CallView key={call.id} call={call} all={all} turns={data!.turns} against={against} compare={setAgainst} pick={pick} started={async id => { await load(); pick(id, call.id); }} linkSession={!chatId} />
						: !data && !error && <p className="dbg-quiet dbg-pad">Loading the calls…</p>}
				</main>
			</div>}
	</div>;
}

const TABS = ["Overview", "System prompt", "Messages", "Tools", "Headers", "Reply", "Raw stream"] as const;
type Tab = (typeof TABS)[number];

function CallView({ call, all, turns, against, compare, pick, started, linkSession }: {
	call: DebugCall; all: DebugCall[]; turns: DebugTurn[]; against: string | null; linkSession: boolean;
	compare: (id: string | null) => void; pick: (id: string, other?: string | null) => void; started: (id: string) => Promise<void>;
}) {
	const [tab, setTab] = useState<Tab>("Overview");
	const [again, setAgain] = useState(false);
	const { value: detail, error } = usePart<CallDetail>("calls/" + call.id, call.state);
	const other = all.find(entry => entry.id === against);
	const count: Partial<Record<Tab, number>> = { Messages: call.messages.filter(message => !isSystem(message.role)).length, Tools: call.toolNames.length };
	const tabs = call.role === "safety" ? TABS.slice(0, 1) : TABS;
	const others = all.filter(entry => entry.id !== call.id && entry.role !== "safety" && entry.state !== "running");

	return <>
		<header className="dbg-head">
			<h2>{callName(call)} <time dateTime={new Date(call.at).toISOString()}>{day(call.at)} {clock(call.at)}</time></h2>
			<p className="dbg-quiet">{call.role === "safety" ? "The safety check runs in the gateway, which keeps no transcript. Its result and time are all there is."
				: <>{call.model}{call.promptReplaced && ", with a replaced system prompt"}</>}</p>
			<div className="dbg-acts">
				{call.role !== "safety" && <label>Compare with <select value={against ?? ""} onChange={event => compare(event.target.value || null)}>
					<option value="">Nothing</option>
					{others.map(entry => <option key={entry.id} value={entry.id}>{clock(entry.at)} {callName(entry)}, {model(entry.model)}</option>)}
				</select></label>}
				{linkSession && call.chatId && <a className="dbg-button" href={"/debug/" + call.chatId}>Open this session</a>}
			</div>
		</header>
		{other ? <Compare first={other} second={call} close={() => compare(null)} /> : <>
			<div className="dbg-tabs" role="tablist" aria-label="Parts of the call" onKeyDown={event => {
				const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
				if (!step) return;
				event.preventDefault();
				const next = tabs[(tabs.indexOf(tab) + step + tabs.length) % tabs.length]!;
				setTab(next);
				event.currentTarget.querySelector<HTMLElement>(`[data-tab="${next}"]`)?.focus();
			}}>{tabs.map(name => <button key={name} type="button" role="tab" data-tab={name} aria-selected={tab === name} tabIndex={tab === name ? 0 : -1} onClick={() => setTab(name)}>
				{name}{count[name] !== undefined && <span className="dbg-quiet"> {count[name]}</span>}
			</button>)}</div>
			<div role="tabpanel" aria-label={tab} className="dbg-panel">
				{tab === "Overview" ? <>
					<Overview call={call} all={all} turns={turns} compare={compare} pick={pick} />
					{call.role !== "safety" && (again && detail ? <RunAgain detail={detail} started={started} close={() => setAgain(false)} />
						: <Button variant="outline" size="sm" disabled={!detail} onClick={() => setAgain(true)}>Run again with changes</Button>)}
				</> : error ? <p role="alert" className="dbg-bad">{error}</p> : !detail ? <p className="dbg-quiet">Loading…</p> : <Part tab={tab} detail={detail} />}
			</div>
		</>}
	</>;
}

function Figures({ calls }: { calls: DebugCall[] }) {
	if (calls.length === 1) return <dl className="dbg-figures">{figures.map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value(calls[0]!)}</dd></div>)}</dl>;
	return <table className="dbg-table"><thead><tr><th scope="col"><span className="sr-only">Figure</span></th>{calls.map(call => <th key={call.id} scope="col">{clock(call.at)}<small>{model(call.model)}</small></th>)}</tr></thead>
		<tbody>{figures.map(([name, value]) => <tr key={name}><th scope="row">{name}</th>{calls.map(call => <td key={call.id}>{value(call)}</td>)}</tr>)}</tbody></table>;
}

interface Bar { name: string; from: number; to: number; note?: string; bad?: boolean; onClick?: () => void; current?: boolean }
/** Rows share one clock, so what overlapped and what waited can be seen. */
function Bars({ title, rows }: { title: string; rows: Bar[] }) {
	const start = Math.min(...rows.map(row => row.from)), length = Math.max(1, Math.max(...rows.map(row => row.to)) - start);
	return <section className="dbg-bars"><h3>{title}</h3>{rows.map((row, index) => <div key={index} data-current={row.current || undefined}>
		{row.onClick ? <button type="button" onClick={row.onClick}>{row.name}</button> : <span>{row.name}</span>}
		<i aria-hidden="true"><i data-bad={row.bad || undefined} style={{ left: `${(row.from - start) / length * 100}%`, width: `${(row.to - row.from) / length * 100}%` }} /></i>
		<b>{seconds(row.to - row.from)}</b>
		{row.note && <p className={row.bad ? "dbg-bad" : "dbg-quiet"}>{row.note}</p>}
	</div>)}</section>;
}

function Overview({ call, all, turns, compare, pick }: { call: DebugCall; all: DebugCall[]; turns: DebugTurn[]; compare: (id: string) => void; pick: (id: string) => void }) {
	const found = warnings(call, all);
	const attempts = call.gateway?.attempts ?? [];
	const last = attempts.at(-1);
	const steps: Bar[] = [];
	const step = (name: string, from?: number, to?: number) => { if (from !== undefined && to !== undefined && to >= from) steps.push({ name, from, to }); };
	if (last) {
		step("App to gateway", call.at, call.gateway!.receivedAt);
		step("Gateway checks", call.gateway!.receivedAt, attempts[0]!.startedAt);
		for (const attempt of attempts.slice(0, -1)) steps.push({ name: "Failed attempt", from: attempt.startedAt, to: attempt.headersAt ?? last.startedAt, bad: true, note: `${attempt.model}: ${attempt.error ?? `answered ${attempt.status}`}` });
	}
	step("Wait for the model", last?.startedAt ?? call.at, call.firstAt ?? call.endAt);
	step("Thinking", call.firstAt, call.answerAt ?? (call.firstAt && call.endAt));
	step("Writing", call.answerAt, call.endAt);

	const turn = call.replayOf ? undefined : turns.find(entry => entry.at <= call.at && call.at <= (entry.endAt ?? Infinity));
	const until = turn?.endAt ?? Date.now();
	const events: Bar[] = turn ? [
		...all.filter(entry => !entry.replayOf && entry.at >= turn.at && entry.at <= until)
			.map(entry => ({ name: callName(entry), from: entry.at, to: entry.endAt ?? until, current: entry.id === call.id, bad: entry.state === "failed", onClick: () => pick(entry.id) })),
		...turn.tools.map(tool => ({ name: tool.name, from: tool.at, to: tool.at + (tool.ms ?? until - tool.at), bad: !!tool.error, note: tool.error })),
	].sort((a, b) => a.from - b.from) : [];

	return <>
		{found.length > 0 && <div className="dbg-warnings">{found.map(({ title, text, against }) => <p key={title}><b>{title}</b> {text}{against && <> <button type="button" onClick={() => compare(against)}>Show the difference</button></>}</p>)}</div>}
		{call.role === "safety" ? <pre>{pretty({ time: seconds(totalMs(call)), ...(call.result ?? { error: call.error }) })}</pre> : <Figures calls={[call]} />}
		{call.role !== "safety" && steps.length > 0 && <Bars title="This call" rows={steps} />}
		{turn && <><Bars title="The whole turn" rows={events} />
			<p className="dbg-quiet">{turn.endAt ? `The turn took ${seconds(turn.endAt - turn.at)} and ended with “${turn.stop ?? "unknown"}”.` : "The turn is still running."}{turn.error && ` ${turn.error}`}</p></>}
	</>;
}

const Gone = () => <p className="dbg-quiet">This part is no longer stored.</p>;
function Text({ children, label = "Copy" }: { children: string; label?: string }) {
	const [copied, setCopied] = useState(false);
	return <div className="dbg-text">
		<Button variant="outline" size="sm" onClick={() => { void navigator.clipboard.writeText(children).then(() => setCopied(true), () => {}); }}>{copied ? "Copied" : label}</Button>
		<pre tabIndex={0}>{children}</pre>
	</div>;
}
const Fold = ({ name, note, open, children }: { name: ReactNode; note?: string; open?: boolean; children: ReactNode }) =>
	<details className="dbg-fold" open={open}><summary><b>{name}</b>{note && <span>{note}</span>}</summary>{children}</details>;

function Part({ tab, detail }: { tab: Tab; detail: CallDetail }) {
	const { call, messages, tools, reply, raw } = detail;
	if (tab === "System prompt") {
		if (!isSystem(call.messages[0]?.role)) return <p className="dbg-quiet">This call had no system prompt.</p>;
		return messages[0] ? <Text>{messageText(messages[0])}</Text> : <Gone />;
	}
	if (tab === "Messages") return <>{messages.map((message, index) => {
		const { role, chars } = call.messages[index]!;
		return !isSystem(role) && <Fold key={index} name={`${index + 1}. ${roleName(role)}`} note={message ? messageText(message).slice(0, 160) : "No longer stored"}>
			{message ? <><Text>{messageText(message)}</Text><Fold name="As sent" note={plural(chars, "character")}><Text>{pretty(message)}</Text></Fold></> : <Gone />}
		</Fold>;
	})}</>;
	if (tab === "Tools") {
		if (!call.tools) return <p className="dbg-quiet">This call had no tools.</p>;
		return Array.isArray(tools) ? <>{(tools as { function?: { name?: string; description?: string } }[]).map((tool, index) =>
			<Fold key={index} name={tool.function?.name} note={tool.function?.description?.slice(0, 160)}><Text>{pretty(tool)}</Text></Fold>)}</> : <Gone />;
	}
	if (tab === "Headers") return <>
		<p className="dbg-quiet">Keys, login tokens and cookies are hidden before anything is stored.</p>
		<Fold open name="Settings sent by the app"><Text>{pretty(call.body)}</Text></Fold>
		<Fold open name="Headers from the app to the gateway"><Text>{pretty(call.sent)}</Text></Fold>
		{call.gateway?.attempts.map((attempt, index) => <Fold key={index} open name={`Gateway to the model${call.gateway!.attempts.length > 1 ? `, attempt ${index + 1}` : ""}`} note={`${attempt.model} ${attempt.status ?? attempt.error ?? ""}`}>
			<Text>{pretty({ settings: attempt.body, sent: attempt.sent, status: attempt.status, received: attempt.received, error: attempt.error })}</Text></Fold>)}
		{call.gateway && <Fold open name="Gateway choices"><Text>{pretty({ paidBy: call.gateway.keySource === "own" ? "The student’s own key" : "UUAIS", comparison: call.gateway.arm ?? "Not part of a comparison" })}</Text></Fold>}
		{call.received && <Fold open name="Headers back to the app" note={String(call.status ?? "")}><Text>{pretty(call.received)}</Text></Fold>}
	</>;
	if (tab === "Reply") {
		if (call.state === "running") return <p className="dbg-quiet">The reply is still arriving.</p>;
		if (!reply) return <Gone />;
		return <Reply reply={reply} error={call.error} />;
	}
	if (!raw) return call.state === "running" ? <p className="dbg-quiet">The reply is still arriving.</p> : <Gone />;
	return <><p className="dbg-quiet">Each piece as it arrived, with the time since the call started.</p>
		<Text>{raw.map(([at, text]) => `${String(at - call.at).padStart(6)} ms  ${text.trimEnd().replaceAll("\n", "\n" + " ".repeat(11))}`).join("\n")}</Text></>;
}

function Reply({ reply, error }: { reply: NonNullable<CallDetail["reply"]>; error?: string }) {
	const parse = (text: string) => { try { return pretty(JSON.parse(text)); } catch { return text; } };
	return <>
		{error && <p className="dbg-bad">{error}</p>}
		{reply.thinking && <Fold name="Thinking" note={plural(reply.thinking.length, "character")}><Text>{reply.thinking}</Text></Fold>}
		{reply.text && <Fold open name="Text"><Text>{reply.text}</Text></Fold>}
		{reply.tools.map((tool, index) => <Fold key={index} open name={`Tool call: ${tool.name}`}><Text>{parse(tool.arguments)}</Text></Fold>)}
		{!reply.text && !reply.tools.length && !error && <p className="dbg-quiet">The model produced no text and no tool call.</p>}
	</>;
}

/** Long runs of equal lines are folded away. */
export function Diff({ before, after }: { before: string; after: string }) {
	const lines = lineDiff(before, after);
	const near = new Set(lines.flatMap(({ kind }, index) => kind === "same" ? [] : [-2, -1, 0, 1, 2].map(step => index + step)));
	const out: ReactNode[] = [];
	let skipped = 0;
	lines.forEach(({ kind, text }, index) => {
		if (!near.has(index)) { skipped++; if (index < lines.length - 1) return; }
		if (skipped) { out.push(<span key={"s" + index} className="dbg-skip">{plural(skipped, "equal line")}</span>); skipped = 0; }
		if (near.has(index)) out.push(<span key={index} data-kind={kind}>{kind === "same" ? "  " : kind === "added" ? "+ " : "− "}{text || " "}</span>);
	});
	return <pre className="dbg-diff" tabIndex={0}>{out}</pre>;
}

function Compare({ first, second, close }: { first: DebugCall; second: DebugCall; close: () => void }) {
	const a = usePart<CallDetail>("calls/" + first.id, first.state), b = usePart<CallDetail>("calls/" + second.id, second.state);
	const names = (from: DebugCall, not: DebugCall) => from.toolNames.filter(name => !not.toolNames.includes(name));
	const only = [names(first, second), names(second, first)];
	const added = second.messages.length - first.messages.length;
	const settings = [pretty(first.body), pretty(second.body)] as const;
	const system = a.value && b.value ? [systemText(a.value), systemText(b.value)] as const : null;
	// A repeated call is about the new reply. Otherwise the question is what changed in the request.
	const again = first.replayOf === second.id || second.replayOf === first.id;
	const replies = a.value && b.value && <div className="dbg-pair">{[a.value, b.value].map(({ call, reply }) => <section key={call.id}><h3>Reply {clock(call.at)}</h3>
				{call.state === "running" ? <p className="dbg-quiet">Still running…</p> : reply ? <Reply reply={reply} error={call.error} /> : <Gone />}</section>)}</div>;
	return <div className="dbg-panel">
		<Button variant="outline" size="sm" onClick={close}>Stop comparing</Button>
		<Figures calls={[first, second]} />
		{(a.error || b.error) && <p role="alert" className="dbg-bad">{a.error || b.error}</p>}
		{a.value && b.value && <>
			{again && replies}
			<h3>What was sent</h3>
			{system![0] === system![1] ? <p>The system prompt is the same.</p> : <Fold open name="The system prompt differs"><Diff before={system![0]} after={system![1]} /></Fold>}
			{first.tools?.key === second.tools?.key ? <p>The tools are the same.</p> : <>
				<p>The tool definitions differ.{only[0]!.length > 0 && ` Only in the first: ${only[0]!.join(", ")}.`}{only[1]!.length > 0 && ` Only in the second: ${only[1]!.join(", ")}.`}</p>
				<Fold name="Show the difference"><Diff before={pretty(a.value.tools)} after={pretty(b.value.tools)} /></Fold></>}
			<Messages a={a.value} b={b.value} added={added} />
			{settings[0] === settings[1] ? <p>The settings are the same.</p> : <Fold open name="The settings differ"><Diff before={settings[0]} after={settings[1]} /></Fold>}
			{!again && replies}
		</>}
	</div>;
}

function Messages({ a, b, added }: { a: CallDetail; b: CallDetail; added: number }) {
	const changed: number[] = [];
	const shared = Math.min(a.messages.length, b.messages.length);
	for (let i = 0; i < shared; i++) if (!isSystem(a.call.messages[i]!.role) && a.call.messages[i]!.key !== b.call.messages[i]!.key) changed.push(i);
	const text = (detail: CallDetail, index: number) => detail.messages[index] ? messageText(detail.messages[index]) || pretty(detail.messages[index]) : "No longer stored";
	return <>
		<p>{changed.length ? `${plural(changed.length, "message")} that both calls have ${changed.length === 1 ? "differs" : "differ"}.` : "The messages both calls have are the same."}
			{added !== 0 && ` The ${added > 0 ? "second" : "first"} call has ${number(Math.abs(added))} more at the end.`}</p>
		{changed.slice(0, 20).map((index, n) => {
			const before = text(a, index), after = text(b, index);
			return <Fold key={index} open={n === 0} name={`Message ${index + 1}, ${roleName(b.call.messages[index]!.role).toLowerCase()}`}>
				{before === after ? <Diff before={pretty(a.messages[index])} after={pretty(b.messages[index])} /> : <Diff before={before} after={after} />}</Fold>;
		})}
		{changed.length > 20 && <p className="dbg-quiet">The other {changed.length - 20} are left out here. Both calls show them in full.</p>}
	</>;
}

function RunAgain({ detail, started, close }: { detail: CallDetail; started: (id: string) => Promise<void>; close: () => void }) {
	const { call } = detail;
	const prompt = systemText(detail);
	const { value: list, error: listError } = usePart<{ models: string[] }>("models", "");
	const effort = (call.gateway?.attempts.at(-1)?.body.reasoning as { effort?: string } | undefined)?.effort;
	const [name, setName] = useState(call.model ?? "");
	const [level, setLevel] = useState<Effort>(EFFORTS.find(entry => entry === effort) ?? "low");
	const [text, setText] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const models = list?.models ?? [];
	const chosen = models.includes(name) ? name : models[0] ?? "";
	const run = async () => {
		setBusy(true); setError("");
		try {
			const { id } = await debugApi<{ id: string }>(`calls/${call.id}/replay`, "POST", { model: chosen, effort: level, ...(text !== null && text !== prompt && { prompt: text }) });
			await started(id);
		} catch (failure) { setError((failure as Error).message); setBusy(false); }
	};
	return <section className="dbg-again" aria-label="Run again with changes">
		<div className="dbg-acts">
			<label>Model <select value={chosen} disabled={!models.length} onChange={event => setName(event.target.value)}>{models.map(entry => <option key={entry}>{entry}</option>)}</select></label>
			<label>Thinking <select value={level} onChange={event => setLevel(event.target.value as Effort)}>{EFFORTS.map(entry => <option key={entry}>{entry}</option>)}</select></label>
			<Button variant="outline" size="sm" onClick={() => setText(text === null ? prompt : null)}>{text === null ? "Edit system prompt" : "Use the original prompt"}</Button>
			<Button size="sm" disabled={busy || !chosen || text?.trim() === ""} onClick={() => void run()}>{busy ? "Starting…" : "Run"}</Button>
			<Button variant="ghost" size="sm" onClick={close}>Close</Button>
		</div>
		{text !== null && <textarea aria-label="System prompt for this run" value={text} onChange={event => setText(event.target.value)} spellCheck={false} rows={16} />}
		<p className="dbg-quiet">Everything else is sent as it was. Tools don’t run and the session stays the same. The run counts towards your weekly allowance.</p>
		{(error || listError) && <p role="alert" className="dbg-bad">{error || listError}</p>}
	</section>;
}
