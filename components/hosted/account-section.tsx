"use client";

/**
 * Hosted Settings → Account: the student's whole-account export (the hosted ZIP
 * route, `GET /api/hosted/export`) and the way to the gateway's account page
 * (sign-in, recovery, passkeys, AI key). A single session's Markdown export is
 * in its sidebar context menu.
 */
import { useEffect, useState } from "react";
import { ArrowUpRightIcon, DownloadIcon } from "lucide-react";
import { SettingsRow } from "@/components/settings/controls";
import { APP_VERSION } from "@/components/settings/update-settings";
import { UsageSetting } from "./sidebar-tools";

// AGPL §13: link the source of the fork that is actually running. The gateway's APP_SOURCE_URL (served by the
// public /gw/api/config) is the single place to set it; upstream's homepage is only the fallback.
const FALLBACK_SOURCE = process.env.LH_HOMEPAGE ?? "";

function useSourceUrl() {
	const [url, setUrl] = useState(FALLBACK_SOURCE);
	useEffect(() => {
		let live = true;
		fetch("/gw/api/config", { credentials: "same-origin" })
			.then((r) => (r.ok ? r.json() : null))
			.then((c: { sourceUrl?: string } | null) => { if (live && c?.sourceUrl && /^https:\/\//.test(c.sourceUrl)) setUrl(c.sourceUrl); })
			.catch(() => {});
		return () => { live = false; };
	}, []);
	return url;
}

const ACTION = "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md border border-border bg-background px-3 text-sm font-medium text-foreground transition-colors hover:bg-accent";

export function HostedAccountSection() {
	const SOURCE = useSourceUrl();
	return <>
		<UsageSetting />
		<SettingsRow testid="account-export" label="Download my data"
			hint="All sessions, your knowledge map, courses and settings, as a ZIP. The file isn't encrypted: keep it somewhere private.">
			{/* A plain download: the route streams the ZIP and names the file. */}
			<a href="/api/hosted/export" download className={ACTION}>
				<DownloadIcon className="size-3.5" aria-hidden />
				Download
			</a>
		</SettingsRow>
		<SettingsRow testid="account-gateway" label="Sign-in, recovery and AI key">
			<a href="/gw/settings" className={ACTION}>
				Open
				<ArrowUpRightIcon className="size-3.5" aria-hidden />
			</a>
		</SettingsRow>
		<SettingsRow testid="account-about" label={`UUAIS Learning System${APP_VERSION ? ` ${APP_VERSION}` : ""}`}
			hint={<>Powered by LearnHarness (AGPL-3.0){SOURCE && <> · <a href={SOURCE} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 hover:text-foreground">Source</a></>}. Course data: course-atlas, CC BY-SA 4.0.</>}>
			<span />
		</SettingsRow>
	</>;
}
