import { useEffect, useState } from "react";
import { DumbbellIcon, FolderOpenIcon, GraduationCapIcon, MapIcon, PlusIcon, SearchIcon } from "lucide-react";
import type { ChatListItem, SessionTreeNode } from "@/src/core";
import { countdownText } from "../hosted-session-controls";
import { useServerEvent, useServerResync } from "@/components/server-events";
import type { ShelfSummary } from "@/lib/hosted-materials";
import { openMaterials } from "./materials";
import { inProgress } from "./desk-session";

type Node = SessionTreeNode<ChatListItem>;

/** Partition within each folder. Keyboard navigation flattens this same tree. */
export function groupSessions(nodes: Node[], now: number) {
	const headings = new Map<string, { label: string; count: number }>();
	function group(level: Node[]): Node[] {
		const folders: Node[] = [], active: Node[] = [], earlier: Node[] = [];
		for (const node of level) {
			if (node.type === "folder") folders.push({ ...node, children: group(node.children) });
			else (inProgress(node.session, now) ? active : earlier).push(node);
		}
		for (const [label, rows] of [["In progress", active], ["Earlier", earlier]] as const) {
			const first = rows[0];
			if (first?.type === "session") headings.set(first.session.id, { label, count: rows.length });
		}
		return [...folders, ...active, ...earlier];
	}
	return { tree: group(nodes), headings };
}

export function rowMeta(chat: ChatListItem, expiry: number | null, time: string) {
	if (expiry !== null) return countdownText(expiry);
	if (chat.pendingQuestion || chat.pendingProblem) return "Your turn";
	if (chat.busy) return "Tutor is writing";
	if (chat.plan) return `Step ${chat.plan.currentIndex + 1} of ${chat.plan.count}`;
	if (chat.kind === "practice") return "Practice";
	return { probe: "Probing", plan: "Planning", teach: "Teaching" }[chat.phase] ?? time;
}

export function RowMeta({ chat, expiry, time }: { chat: ChatListItem; expiry: number | null; time: string }) {
	const label = rowMeta(chat, expiry, time);
	return <span className="study-meta">
		{chat.course && <span className="study-code">{chat.course.code}</span>}
		<span className={expiry !== null ? "text-warning" : label === "Your turn" ? "study-turn" : undefined}>
			{label === "Tutor is writing" && <span className="study-writing" aria-hidden><i /><i /><i /></span>}
			{label}
		</span>
	</span>;
}

export function StudyNav({ go, expanded, search, filtered }: {
	go: (path: string) => void; expanded: boolean; search: () => void; filtered: boolean;
}) {
	return <nav className="study-nav" aria-label="Study" data-testid="sidebar-actions">
		<button type="button" data-testid="new-session" onClick={() => go("/chat/new")}><PlusIcon />Teach me</button>
		<button type="button" data-testid="new-session-practice" onClick={() => go("/chat/new?mode=practice")}><DumbbellIcon />Practise</button>
		<button type="button" aria-label={filtered ? "Search sessions, filter active" : "Search sessions"} aria-expanded={expanded}
			aria-controls="study-search" data-filtered={filtered || undefined} onClick={search}><SearchIcon /></button>
		<button type="button" data-testid="course-selector" onClick={() => go("/courses")}><GraduationCapIcon />My courses</button>
		<button type="button" data-testid="study-map" onClick={() => go("/map")}><MapIcon />Map</button>
	</nav>;
}

export function MaterialRow({ code, shelf: { title, files, unread }, open }: { code: string; shelf: ShelfSummary; open: () => void }) {
	return <button type="button" onClick={open} title={`Files in ${title}`}>
		<FolderOpenIcon aria-hidden />
		<span className="study-course">{title}</span>
		<span className="study-meta"><span className="study-code">{code}</span><span>{files} {files === 1 ? "file" : "files"}</span>
			{!!unread && <span className="text-warning">{unread === files ? "text not read" : `${unread} not fully read`}</span>}</span>
	</button>;
}

/** The courses that have files, first in the list. */
export function MaterialRows({ go }: { go: (path: string) => void }) {
	const [shelves, setShelves] = useState<Record<string, ShelfSummary>>({});
	const load = () => {
		void fetch("/api/hosted/courses/state", { cache: "no-store" }).then(async response => {
			if (response.ok) setShelves((await response.json() as { materials?: Record<string, ShelfSummary> }).materials ?? {});
		}).catch(() => {});
	};
	useEffect(load, []);
	useServerEvent("plugin-message", event => { if (event.pluginId === "course-selector" && event.topic === "changed") load(); });
	useServerResync(load);
	const rows = Object.entries(shelves);
	if (!rows.length) return null;
	return <ul className="study-materials" aria-label="Course materials">{rows.map(([ref, shelf]) => <li key={ref}>
		<MaterialRow code={ref.split("/").at(-1)!} shelf={shelf} open={() => openMaterials(ref, go)} />
	</li>)}</ul>;
}

/** The app suppresses native Tab at capture. Give the search shortcut a local
 * path through all filters before returning to the usual composer cycle. */
export function searchKeys(event: React.KeyboardEvent<HTMLDivElement>) {
	if (event.altKey || event.metaKey || event.ctrlKey) return;
	// Next delegates React events to document, where the dock also listens.
	// Stop the native sibling listener as well as React propagation.
	if (event.key === "Enter" || event.key === " ") {
		event.nativeEvent.stopImmediatePropagation();
		event.stopPropagation();
		return;
	}
	if (event.key !== "Tab") return;
	const items = [...event.currentTarget.querySelectorAll<HTMLElement>("input, button:not(:disabled)")];
	const index = items.indexOf(event.target as HTMLElement);
	const next = items[index + (event.shiftKey ? -1 : 1)];
	if (!next) return;
	event.preventDefault();
	event.nativeEvent.stopImmediatePropagation();
	event.stopPropagation();
	next.focus();
}
