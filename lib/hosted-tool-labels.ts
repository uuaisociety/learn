/** Shared with the hosted tool definitions. Client code must not import the course database. */
export const courseToolLabels = {
	atlas_find_courses: "Search courses",
	atlas_read_course: "Read course syllabus",
	atlas_read_school_syllabus: "Read school syllabus",
	atlas_record_outcome: "Record learning outcome",
	course_budget: "Save course time budget",
} as const;

export const materialToolLabels = {
	materials_list: "List course materials",
	materials_search: "Search course materials",
	materials_read: "Open course materials",
} as const;

export function hostedToolLabel(name: string): string {
	if (Object.hasOwn(materialToolLabels, name)) return materialToolLabels[name as keyof typeof materialToolLabels];
	if (Object.hasOwn(courseToolLabels, name)) return courseToolLabels[name as keyof typeof courseToolLabels];
	const words = name.replace(/^atlas_/i, "").replace(/[_-]+/g, " ").trim().toLowerCase();
	return words ? words[0]!.toUpperCase() + words.slice(1) : "Tool";
}

// These are tutor operations. Questions, learner assessments, problems,
// plans and prose references have dedicated student-facing renderers.
const internalTools = new Set([
	"list_sessions", "list_propositions", "query_sessions", "grep_sessions", "send_to_user",
	"materials_list", "materials_search", "plan_init", "read", "ls", "find", "grep", ...Object.keys(courseToolLabels),
]);

export function hiddenToolRow(name: string, state?: string) {
	// A finished read shows which file the tutor opened. The attempt does not.
	if (name === "materials_read") return state !== "output-available";
	return state === "input-streaming" || internalTools.has(name) || name.startsWith("atlas_");
}
