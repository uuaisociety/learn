import { notFound } from "next/navigation";
import { buildTutorialScript } from "@/src/server";
import { TutorialScreen } from "@/components/tutorial/tutorial";

export const dynamic = "force-dynamic";

/** The hosted Setup's interactive tutorial (plan §8.1 item 5). The scripted lesson
 *  is built here on each visit; nothing in it is read from or written to the
 *  student's records. */
export default async function TutorialPage({ searchParams }: { searchParams: Promise<{ course?: string }> }) {
	if (process.env.UUAIS_HOSTED !== "1") notFound();
	const { course } = await searchParams;
	return <TutorialScreen script={buildTutorialScript()} chooseCourse={course === "choose"} />;
}
