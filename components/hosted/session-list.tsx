import { DumbbellIcon, GraduationCapIcon, MapIcon, PlusIcon, SearchIcon } from "lucide-react";
import type { ChatListItem, SessionTreeNode } from "@/src/core";
import { countdownText } from "../hosted-session-controls";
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
