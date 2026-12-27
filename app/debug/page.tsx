import { notFound } from "next/navigation";
import { DebugPage } from "@/components/hosted/debug";
import { debugMode } from "@/src/server";

export const dynamic = "force-dynamic";

/** Debug mode: the latest model calls across every session, for the few accounts that have it. */
export default function Page() {
	if (process.env.UUAIS_HOSTED !== "1" || !debugMode()) notFound();
	return <DebugPage />;
}
