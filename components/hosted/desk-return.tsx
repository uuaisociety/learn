"use client";

import { createContext, useContext, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useServerEvent, useServerResync } from "../server-events";
import { expireStudentGraph } from "./student-graph";
import { DeskSessions, resumeSession } from "./desk-session";

/** Consume the existing gateway handoff once, on the first route out of the
 * unlocked desk. A reload or a later visit to the desk has no such handoff. */
export const UnlockedSession = createContext<string | null>(null);

export function DeskReturn({ path, children }: { path: string; children: ReactNode }) {
	useServerEvent("activity-changed", expireStudentGraph);
	useServerResync(expireStudentGraph);
	const sessions = useContext(DeskSessions);
	// The sidebar may finish during the existing dissolve. Never hold the
	// overlay open for it or put a decrypted title in the boot handoff.
	useLayoutEffect(() => {
		const status = document.querySelector("#uuais-boot.is-open .uuais-boot-status");
		if (!status || !sessions) return;
		const session = path === "/" ? resumeSession(sessions, Date.now()) : sessions.find(s => path === "/chat/" + s.id);
		if (!session) return;
		const topic = document.createElement("strong");
		topic.textContent = "(" + (session.plan?.current ?? session.title) + ")";
		status.replaceChildren("Back to ", topic, ".");
	}, [sessions, path]);
	const waiting = useRef<boolean | undefined>(undefined);
	const [target, setTarget] = useState<string | null>(null);
	useLayoutEffect(() => {
		if (waiting.current === undefined) waiting.current = path === "/" && !!document.querySelector("#uuais-boot.is-open");
		if (path === "/") {
			setTarget(null);
			return;
		}
		setTarget(waiting.current && path.startsWith("/chat/") ? path.slice(6) : null);
		waiting.current = false;
	}, [path]);
	return <UnlockedSession.Provider value={target}>{children}</UnlockedSession.Provider>;
}
