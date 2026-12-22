import { createContext } from "react";
import type { ChatListItem } from "@/src/core";

/** The same unfiltered, document-scoped snapshot the sidebar renders. */
export const DeskSessions = createContext<ChatListItem[] | null>(null);

export function inProgress(chat: ChatListItem, now: number) {
	return !chat.concluded && now - Date.parse(chat.updatedAt) <= 14 * 86400_000;
}

export function resumeSession(chats: readonly ChatListItem[], now: number) {
	let waiting: ChatListItem | undefined, latest: ChatListItem | undefined;
	for (const chat of chats) {
		const updated = Date.parse(chat.updatedAt);
		if (!inProgress(chat, now)) continue;
		if (!latest || updated > Date.parse(latest.updatedAt)) latest = chat;
		if ((chat.pendingQuestion || chat.pendingProblem) && (!waiting || updated > Date.parse(waiting.updatedAt))) waiting = chat;
	}
	return waiting ?? latest;
}
