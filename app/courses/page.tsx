import { notFound } from "next/navigation";
import { CourseSelectorScreen } from "@/components/course-selector";

/** The hosted Course selector (the desktop app has the Course selector plugin instead). */
export default function CoursesPage() {
	if (process.env.UUAIS_HOSTED !== "1") notFound();
	return <CourseSelectorScreen />;
}
