/** Shapes of the hosted Course selector API (/api/hosted/courses/*), shared by
 * src/hosted/courses.ts and components/course-selector.tsx. */
import type { CourseBudget } from "../plugins/course-selector/src/budget.ts";
import type { Enrolment, OutcomeMark } from "../plugins/course-selector/src/store.ts";
import type { ShelfSummary } from "./hosted-materials.ts";

export type { CourseBudget };
export type { CourseView } from "../plugins/course-selector/src/protocol.ts";
export type CoursesLang = "sv" | "en";

/** What the Course selector page reads. */
export interface OutcomeTotals {
	outcomes: number;
	demonstrated: number;
	nextOpen: { id: string; text: string } | null;
	/** Syllabus order, including gaps in LO numbering. */
	ids: string[];
}

export interface CoursesState {
	lang: CoursesLang;
	progress: {
		/** Keyed by course reference, independent of enrolment and syllabus version. */
		budgets?: Record<string, CourseBudget>;
		enrolments: (Enrolment & { readOnly?: boolean; totals?: OutcomeTotals })[];
		/** Keyed by `<ref>@<term>[.vN]`, then outcome id (LO3). */
		outcomes: Record<string, Record<string, OutcomeMark>>;
	};
	/** Courses that have files, keyed by course reference. */
	materials?: Record<string, ShelfSummary>;
	source: { label: string; counts: { courses: number; programmes: number; school: number; institutions: number } } | null;
	error: string | null;
	loading: boolean;
	owners: { id: string; name: Partial<Record<string, string>>; national: boolean }[];
}
