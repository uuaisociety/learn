/** Shared with the hosted tool definitions. Client code must not import the course database. */
export const courseToolLabels = {
	atlas_find_courses: "Search courses",
	atlas_read_course: "Read course syllabus",
	atlas_read_school_syllabus: "Read school syllabus",
	atlas_record_outcome: "Record learning outcome",
} as const;

export function hostedToolLabel(name: string): string {
	if (Object.hasOwn(courseToolLabels, name)) return courseToolLabels[name as keyof typeof courseToolLabels];
	const words = name.replace(/^atlas_/i, "").replace(/[_-]+/g, " ").trim().toLowerCase();
	return words ? words[0]!.toUpperCase() + words.slice(1) : "Tool";
}
