import "@/components/hosted/home-desk.css";
import { Home } from "@/components/home";
import { ComposerModelDisplay } from "@/components/model-picker";
import { redirect } from "next/navigation";
import { coursesState, firstComposerModel, readSettingsRecord } from "@/src/server";
import { resolveSettings, slotsConfigured } from "@/src/core";

// Dynamic: the configured state is server-rendered into the page (the
// setup CTA's truth on the first frame), and every navigation re-reads
// the record (dynamic routes aren't cached client-side).
export const dynamic = "force-dynamic";

export default async function HomePage({ searchParams }: { searchParams: Promise<{ setup?: string; course?: string }> }) {
	// Hosted Setup hands over with ?setup=course or ?setup=tutorial[&course=choose]
	// (gateway Setup.tsx): the Course selector, or the tutorial, which ends at the
	// Course selector when the student chose to pick a course and has none yet.
	if (process.env.UUAIS_HOSTED === "1") {
		const { setup, course } = await searchParams;
		if (setup === "course") redirect("/courses");
		if (setup === "tutorial") redirect(course === "choose" ? "/tutorial?course=choose" : "/tutorial");
	}
	// First-run gate (model-slots wave): chats cannot start until the user
	// has picked all three slots — the dock shows the CTA while the raw
	// record's models section lacks any slot pin.
	const record = readSettingsRecord();
	// GRAPH RENDERING (owner, 2026-10-06): off = the home's main view is
	// the chains view. Resolved through the one core resolver (missing
	// section / absent key → factory default on); re-read per navigation.
	const rendering = resolveSettings(record ?? null).graph.rendering;
	const progress = process.env.UUAIS_HOSTED === "1" ? (await coursesState()).progress : undefined;
	return (
		<ComposerModelDisplay seed={firstComposerModel(record?.models)}>
			<Home progress={progress} initialConfigured={slotsConfigured(record?.models)} rendering={rendering} />
		</ComposerModelDisplay>
	);
}
