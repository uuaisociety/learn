export function QuestionKind({ label }: { label?: string }) {
	return label === "Recall" || label === "Prediction" ? <span className="study-kind">{label}</span> : null;
}

export function optionOverflow(count: number, expanded: boolean, selected: ReadonlySet<number>) {
	// A restored draft must never have a selected answer hidden from view.
	return expanded || Array.from(selected).some(index => index >= 4) ? 0 : Math.max(0, count - 4);
}
