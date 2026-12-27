import type { Metadata } from "next";
import { JetBrains_Mono, Source_Sans_3 } from "next/font/google";
import { cookies } from "next/headers";
import { connection } from "next/server";
import "katex/dist/katex.min.css";
import "./globals.css";
// UUAIS hosted surfaces (components/hosted): namespaced, inert in desktop builds.
import "@/components/hosted/boot/boot.css";
import "@/components/hosted/motion.css";
// UUAIS hosted skin: inert unless <html> carries the hosted-only `uuais` class.
import "./uuais.css";
import "./materials.css";
import "./debug.css";
import { AppShell, SidebarProvider } from "@/components/sidebar";
import { ActivityProvider } from "@/components/activity-dock";
import { ServerEventsProvider } from "@/components/server-events";
import { AppearanceProvider } from "@/components/settings/appearance";
import UpdateBanner from "@/components/update-banner";
import { PluginsProvider } from "@/components/plugins";
import { debugMode, draftScope, readThemeBoot } from "@/src/server";
import { BootScreen } from "@/components/hosted/boot/boot-screen";
import { UuaisScheme } from "@/components/hosted/uuais-scheme";
import { UUAIS_SCHEME_COOKIE, uuaisThemeIdFor } from "@/src/core/uuais-themes";

const hosted = process.env.UUAIS_HOSTED === "1";

// Chrome = JetBrains Mono, teaching prose = Source Sans 3, titles = CMU
// Serif (the bundled lh-cmu @font-face in globals.css — no CDN).
const ui = JetBrains_Mono({ subsets: ["latin"], variable: "--font-jetbrains" });
const prose = Source_Sans_3({ subsets: ["latin"], variable: "--font-sans3" });

export const metadata: Metadata = {
	// Hosted builds (npm run build:hosted sets UUAIS_HOSTED=1) carry the UUAIS name.
	title: process.env.UUAIS_HOSTED === "1" ? "UUAIS Learning System" : "Learning Harness",
	description: "A teacher agent with a memory — sessions, quizzes, and a knowledge graph of what you know.",
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
	// The theme is server-rendered — its class AND its color variables —
	// so no first frame ever shows the wrong theme. connection(): the
	// record and the theme files are per-machine disk state — without it a
	// prerendered route (settings) would bake the BUILD machine's record.
	await connection();
	// Hosted: a student without a chosen theme gets UUAIS Paper or Ink by device scheme.
	const scheme = hosted ? (await cookies()).get(UUAIS_SCHEME_COOKIE)?.value : undefined;
	const { appearance, theme, vars } = readThemeBoot(hosted ? uuaisThemeIdFor(scheme === "dark" ? "dark" : "light") : undefined);
	return (
		<html
			lang="en"
			className={`${theme.mode} ${ui.variable} ${prose.variable}${hosted ? " uuais" : ""}`}
			style={vars as React.CSSProperties}
			suppressHydrationWarning
		>
			<body data-draft-scope={hosted ? draftScope() : undefined} data-debug={hosted && debugMode() ? "true" : undefined} className="min-h-dvh antialiased">
			{/* UUAIS loading screen (hosted only): painted before hydration. */}
			{process.env.UUAIS_HOSTED === "1" && <BootScreen />}
			{/* The notification channel rides OUTSIDE everything: sidebar, dock,
				 and pages all subscribe as the polls retire (push S3, 2026-10-02). */}
			<ServerEventsProvider>
				<PluginsProvider>
					<AppearanceProvider initialAppearance={appearance} initialTheme={theme}>
						{hosted && <UuaisScheme />}
						<SidebarProvider>
							<ActivityProvider>
								<AppShell>{children}</AppShell>
							</ActivityProvider>
						</SidebarProvider>
					</AppearanceProvider>
				</PluginsProvider>
			</ServerEventsProvider>
			{/* Auto-update banner (Wave C): fixed card, Electron-only pushes. */}
			<UpdateBanner />
		</body>
		</html>
	);
}
