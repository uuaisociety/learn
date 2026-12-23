import path from "node:path";

type Segment = { path: string; shared: boolean; file: string };

/** Keep the desktop fragments intact. Hosted lessons have neither background
 * jobs nor the local-file image and annotation tools. */
export function hostedSegments(segments: Segment[], dir: string): Segment[] {
	return segments
		.filter(s => s.path !== "teacher/40-jobs.md" && s.path !== "teacher/55-images.md")
		.map(s => s.path === "teacher/50-demos.md"
			? { path: "hosted/50-graphs.md", shared: false, file: path.join(dir, "hosted/50-graphs.md") }
			: s);
}

// A few instructions for the disabled tools also occur inside otherwise
// essential fragments. Keep these edits local to their source paragraphs.
export function hostedText(segment: string, text: string): string {
	switch (segment) {
		case "teacher/10-planning.md":
			return text.replace("dispatch research to check it", "check it before teaching");
		case "teacher/20-teaching.md":
			return text.replace("three paragraphs and a demo", "three paragraphs and a figure");
		case "prober/10-probe-doctrine.md":
			return text.replace(/^If the learner references a local file,.*$/m, "Ask the learner to attach any material you need to inspect.");
		case "practice/00-base.md":
			return text.replace(/^\*\*Fact checks\.\*\*.*$/m, "**Fact checks.** Never build a problem, model solution, verdict or hint on a fact you cannot verify.");
		default:
			return text;
	}
}
