"use client";
/**
 * Hosted builds follow the device's light/dark preference, like uuais.com,
 * until the student picks a theme in Settings. The server renders the first
 * paint from the `uuais-scheme` cookie (app/layout.tsx), which the gateway's
 * pages set before the app ever loads; this keeps the cookie current and
 * re-renders when the device switches while the app is open.
 */
import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { useAppearance } from "@/components/settings/appearance";
import { UUAIS_SCHEME_COOKIE, uuaisThemeIdFor } from "@/src/core/uuais-themes";

export function UuaisScheme() {
	const { delta, activeTheme } = useAppearance();
	const router = useRouter();
	const chosen = delta?.theme;
	const activeId = activeTheme.id;
	useEffect(() => {
		const query = matchMedia("(prefers-color-scheme: dark)");
		const sync = () => {
			const scheme = query.matches ? "dark" : "light";
			const secure = location.protocol === "https:" ? "; secure" : "";
			document.cookie = `${UUAIS_SCHEME_COOKIE}=${scheme}; path=/; max-age=31536000; samesite=lax${secure}`;
			if (!chosen && activeId !== uuaisThemeIdFor(scheme)) router.refresh();
		};
		sync();
		query.addEventListener("change", sync);
		return () => query.removeEventListener("change", sync);
	}, [chosen, activeId, router]);
	return null;
}
