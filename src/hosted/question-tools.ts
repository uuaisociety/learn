import { Type, type TObject, type TSchema } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { invalidInputResult } from "../agent/tool-execute.ts";
import { posedQuestionsOf, type LhMessage } from "../core/native-messages.ts";
import {
	debateProblem, dropUnusedFields, MAX_DEBATE_ROUNDS, reasonField, WRITTEN_FORMATS, writtenFields, writtenProblems, type WrittenFields,
} from "../core/question-formats.ts";

const FORMAT_HELP: Record<(typeof WRITTEN_FORMATS)[number], string> = {
	free_text: "free_text = an open question answered in prose.",
	own_words: "own_words = explain a concept in their own words, as to a friend who hasn't taken the course.",
	fill_blanks: "fill_blanks = type into gaps. Write the gaps as [[1]], [[2]] in `question`, outside maths, and list the accepted answers in `blanks`.",
	find_mistake: "find_mistake = pick the wrong line of a worked solution and say what is wrong. Put the lines in `steps` and the wrong line's number in `mistakeStep`.",
	debate: `debate = the student defends or corrects one claim while you push back, for up to ${MAX_DEBATE_ROUNDS} rounds. \`question\` is the bare claim, true or false. The card adds “Defend or correct this claim”. After each reply, call again with format debate and the same nodeId, and put only your next challenge in \`question\`. The answer stays hidden until the debate ends.`,
	code: "code = write code. Nothing runs it, so you judge it by reading. Say in `question` what the code gets and returns.",
};

const { format: _format, reason: _reason, ...details } = writtenFields;

/** `quiz` and `probe`, with a line for the student on why they got this type. */
function choiceTool(tool: AgentTool<any>): AgentTool<any> {
	const { question, ...rest } = (tool.parameters as TObject).properties;
	const { type, nodeId, ...fields } = rest as Record<string, TSchema>;
	return {
		...tool,
		description: tool.description.replace(" No free-text answers — for non-graded questions use ask_user_question instead.", ""),
		parameters: Type.Object({ ...(type && { type }), ...(nodeId && { nodeId }), reason: Type.Optional(reasonField), question: question!, ...fields }),
		prepareArguments: args => dropUnusedFields(tool.prepareArguments ? tool.prepareArguments(args) : args) as never,
	};
}

/** `explain` and `recall`, in every written format. The saved lesson decides which debate round comes next. */
function writtenTool(tool: AgentTool<any>, messages?: () => readonly LhMessage[]): AgentTool<any> {
	const formats = WRITTEN_FORMATS.filter(format => format !== "debate" || messages);
	const { question, correctAnswer, details: context, ...position } = (tool.parameters as TObject).properties;
	return {
		...tool,
		description: "Ask the student a WRITTEN graded question. `format` decides how it is answered: " +
			formats.map(format => FORMAT_HELP[format]).join(" ") +
			` Commit the full answer, with its reasoning, in \`correctAnswer\` before the student sees the question, and judge the reply against it.` +
			(position.nodeId ? " Set `nodeId` (required) to the plan node this question is about. It is checked against the plan map." : ""),
		parameters: Type.Object({
			...position,
			format: Type.Union(formats.map(format => Type.Literal(format)), { description: "REQUIRED. How the student answers, as a bare word." }),
			reason: Type.Optional(reasonField),
			question: question!, details: context!, ...details, correctAnswer: correctAnswer!,
		}),
		prepareArguments: args => dropUnusedFields(tool.prepareArguments ? tool.prepareArguments(args) : args) as never,
		execute: async (id, input: WrittenFields & { question: string }, ...rest) => {
			const problems = writtenProblems(input);
			const over = messages && debateProblem(posedQuestionsOf(messages(), id), { tool: tool.name, input });
			if (over) problems.push(over);
			return problems.length ? invalidInputResult(tool.name, problems) : tool.execute(id, input, ...rest);
		},
	};
}

export const probeQuestions = (probe: AgentTool<any>, recall: AgentTool<any>) => ({ probe: choiceTool(probe), recall: writtenTool(recall) });
export const teachQuestions = (quiz: AgentTool<any>, explain: AgentTool<any>, messages: () => readonly LhMessage[]) =>
	({ explain: writtenTool(explain, messages), quiz: choiceTool(quiz) });
