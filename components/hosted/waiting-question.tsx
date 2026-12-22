import { questionParts } from "@/lib/hosted-question";
import { ToolContentResponse } from "../ai-elements/message";

/** The desk already ships the transcript renderer for the warm-up card. */
export function WaitingQuestion({ question }: { question: string }) {
	const parts = questionParts(question);
	const math = parts.some(part => part.kind === "math" || part.kind === "environment");
	return <div className="study-waiting-question">
		{math ? <ToolContentResponse controls={false} skipHtml>
			{parts.map(part => part.kind === "environment" ? "$" + part.raw + "$" : part.raw).join("")}
		</ToolContentResponse> : question}
	</div>;
}
