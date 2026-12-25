import path from "node:path";

type Segment = { path: string; shared: boolean; file: string };

/** Keep the desktop fragments intact. Hosted lessons have neither background
 * jobs nor the local-file image and annotation tools. */
export function hostedSegments(segments: Segment[], dir: string): Segment[] {
	const hosted = (file: string) => ({ path: "hosted/" + file, shared: false, file: path.join(dir, "hosted", file) });
	return segments
		.filter(s => s.path !== "teacher/40-jobs.md" && s.path !== "teacher/55-images.md")
		.flatMap(s => {
			switch (s.path) {
				case "teacher/50-demos.md": return [hosted("50-graphs.md")];
				case "prober/10-probe-doctrine.md": return [s, hosted("11-probe-budget.md"), hosted("12-probe-materials.md")];
				case "teacher/10-planning.md": return [s, hosted("11-plan-budget.md")];
				default: return [s];
			}
		});
}

// Some hosted rules differ inside otherwise
// essential fragments. Keep these edits local to their source paragraphs.
export function hostedText(segment: string, text: string): string {
	switch (segment) {
		case "teacher/10-planning.md":
			return text.replace("dispatch research to check it", "check it before teaching");
		case "teacher/20-teaching.md":
			return text.replace("three paragraphs and a demo", "three paragraphs and a figure");
		case "prober/10-probe-doctrine.md":
			return text.replace(/^If the learner references a local file,.*$/m, "Ask the learner to attach any material you need to inspect.");
		case "shared/20-question-tools.md":
			return text.replace('with "(Recommended)" appended.', 'with "(Recommended)" appended unless the question specifies another suffix.');
		case "practice/00-base.md":
			return text.replace(/^\*\*Fact checks\.\*\*.*$/m, "**Fact checks.** Never build a problem, model solution, verdict or hint on a fact you cannot verify.");
		default:
			return text;
	}
}
