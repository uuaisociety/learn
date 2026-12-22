"use client";

import { createContext, useLayoutEffect, useRef, useState, type ReactNode } from "react";

/** Consume the existing gateway handoff once, on the first route out of the
 * unlocked desk. A reload or a later visit to the desk has no such handoff. */
export const UnlockedSession = createContext<string | null>(null);

export function DeskReturn({ path, children }: { path: string; children: ReactNode }) {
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
