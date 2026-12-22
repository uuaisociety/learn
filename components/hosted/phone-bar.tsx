"use client";

import Link from "next/link";
import { ArrowRightIcon } from "lucide-react";
import type { ChatListItem } from "@/src/core";
import { resumeSession } from "./desk-session";

export function PhoneBar({ sessions }: { sessions: ChatListItem[] | null }) {
	const session = sessions && resumeSession(sessions, Date.now());
	if (!session) return null;
	function start() {
		const input = document.querySelector<HTMLElement>(".desk-compose [contenteditable=true]");
		input?.focus({ preventScroll: true });
		input?.scrollIntoView({ block: "center" });
	}
	return <nav className="study-phone-bar" aria-label="Study desk">
		<Link href={"/chat/" + session.id} prefetch={false}>
			<span>Continue {session.plan?.current ?? session.title}</span><ArrowRightIcon size={18} />
		</Link>
		<button type="button" onClick={start}>Start something new</button>
	</nav>;
}
