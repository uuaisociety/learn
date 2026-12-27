import { notFound } from "next/navigation";
import { DebugPage } from "@/components/hosted/debug";
import { debugMode, getChat } from "@/src/server";

export const dynamic = "force-dynamic";

/** Debug mode for one session: its model calls and its transcript. */
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	if (process.env.UUAIS_HOSTED !== "1" || !debugMode() || !getChat(id)) notFound();
	return <DebugPage key={id} chatId={id} />;
}
