import { notFound } from "next/navigation";
import { Home } from "@/components/home";
import { ComposerModelDisplay } from "@/components/model-picker";
import { firstComposerModel, readSettingsRecord } from "@/src/server";
import { resolveSettings, slotsConfigured } from "@/src/core";

export const dynamic = "force-dynamic";

export default function MapPage() {
	if (process.env.UUAIS_HOSTED !== "1") notFound();
	const record = readSettingsRecord();
	return (
		<ComposerModelDisplay seed={firstComposerModel(record?.models)}>
			<Home map initialConfigured={slotsConfigured(record?.models)} rendering={resolveSettings(record ?? null).graph.rendering} />
		</ComposerModelDisplay>
	);
}
