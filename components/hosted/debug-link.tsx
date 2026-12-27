"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { BugIcon } from "lucide-react";

/** The way into debug mode. The server marks the page for the few accounts that have it. */
export function DebugLink() {
	const [on, setOn] = useState(false);
	const chat = /^\/(?:chat|debug)\/([\w-]+)/.exec(usePathname() ?? "")?.[1];
	useEffect(() => setOn(document.body.dataset.debug === "true"), []);
	if (!on) return null;
	return <Link href={chat && chat !== "new" ? "/debug/" + chat : "/debug"} prefetch={false} data-testid="debug-link"
		className="flex items-center gap-1.5 rounded-md px-2 py-1.5 text-xs uppercase tracking-wider text-muted-foreground transition-colors hover:bg-accent hover:text-foreground">
		<BugIcon className="size-3" aria-hidden />
		Debug
	</Link>;
}
