export function QuestionKind({ label }: { label?: string }) {
	return label === "Recall" || label === "Prediction" ? <span className="study-kind">{label}</span> : null;
}
