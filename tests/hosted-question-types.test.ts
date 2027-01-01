/** The written question types: marking gaps, authoring rules, debate rounds and the tutor's tools. */
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
Object.assign(process.env, { UUAIS_HOSTED: "1", LH_HOSTED: "1", UUAIS_DATA_DIR: mkdtempSync(join(tmpdir(), "lh-types-")) }); // before any app module loads
const {
	askAsAnswer, buildAnswer, compactAnswerForModel, debateProblem, debateRounds, gapMatches, newAnswerResult, parseExplainInput, plainGaps, writtenFormat, writtenProblems,
} = await import("../src/core/index.ts");
const { nativeInputCause, posedQuestionsOf } = await import("../src/core/native-messages.ts");
const { answeredQuestions, questionFormat, quizMetric } = await import("../lib/hosted-feedback.ts");
const { lessonExcerpt } = await import("../src/hosted/feedback.ts");
const { questionSummary } = await import("../src/hosted/desk-summary.ts");
const { probeQuestions, teachQuestions } = await import("../src/hosted/question-tools.ts");
const { probeExplainTool, probeQuizTool, teachExplainToolFor, teachQuizToolFor } = await import("../src/agent/tools.ts");
type QuestionData = import("../src/core/index.ts").QuestionData;
type PosedQuestion = import("../src/core/index.ts").PosedQuestion;
type LhMessage = import("../src/core/index.ts").LhMessage;

test("a gap accepts the same answer written another way, and nothing else", () => {
	const right: [string, string][] = [["Continuous.", "continuous"], ["f( a )", "$f(a)$"], ["0,5", "0.5"], ["1/2", "0.5"], ["1½", "1.5"], ["2·10^3", "2000"],
		["10⁸", "10^8"], ["9.8 m", "9.8m"], ["−3", "-3"], ["x²", "x^2"], ["  chain   rule ", "chain rule"]];
	for (const [given, accept] of right) assert.ok(gapMatches(given, { accept: [accept] }), `${given} = ${accept}`);
	const wrong: [string, string][] = [["", "0"], ["108", "10^8"], ["11/2", "1 1/2"], ["chainrule", "chain rule"], ["3", "-3"], ["discontinuous", "continuous"]];
	for (const [given, accept] of wrong) assert.ok(!gapMatches(given, { accept: [accept] }), `${given} is not ${accept}`);
	assert.ok(gapMatches("3.14", { accept: ["3.1416"], tolerance: 0.01 }));
	assert.ok(!gapMatches("3.1", { accept: ["3.1416"], tolerance: 0.01 }));
});

test("a card that can't be answered goes back to the tutor", () => {
	const problems = (input: object) => writtenProblems({ question: "Q", ...input }).join(" ");
	assert.match(problems({ format: "fill_blanks" }), /needs `blanks`/);
	assert.match(problems({ format: "fill_blanks", question: "[[1]] and [[1]]", blanks: [{ accept: ["a"] }] }), /appears twice/);
	assert.match(problems({ format: "fill_blanks", question: "$x = [[1]]$", blanks: [{ accept: ["a"] }] }), /inside maths/);
	assert.match(problems({ format: "fill_blanks", question: "[[1]] [[2]]", blanks: [{ accept: ["a"] }] }), /has \[\[2\]\]/);
	assert.match(problems({ format: "find_mistake", steps: ["one"], mistakeStep: 1 }), /2 to 10 lines/);
	assert.match(problems({ format: "find_mistake", steps: ["one", "two"], mistakeStep: 3 }), /mistakeStep/);
	assert.equal(problems({ format: "find_mistake", steps: ["one", "two"], mistakeStep: 0 }), "", "a solution may be right");
	assert.equal(problems({ format: "code" }), "");
	assert.equal(writtenFormat({ format: "nonsense" }), "free_text");
	assert.equal(writtenFormat({ blanks: [{ accept: ["a"] }] }), "fill_blanks");
	assert.equal(plainGaps("A [[1]] is [[2]]."), "A ____ is ____.");
	assert.equal(questionSummary("A [[1]] thing").includes("[["), false);
});

const question = (changes: Partial<QuestionData>): QuestionData =>
	({ kind: "explain", question: "Q", mode: "text", options: [], committedAnswer: "Key", createdAt: "now", ...changes }) as QuestionData;

test("answers carry the marks the app can give, and a readable text", () => {
	const gaps = buildAnswer(question({ format: "fill_blanks", gaps: [{ accept: ["a"] }, { accept: ["b"] }] }), { gaps: ["A"] }, "explain");
	assert.deepEqual(gaps.gaps, [{ given: "A", correct: true }, { given: "", correct: false }]);
	assert.equal(gaps.correct, false);
	assert.equal(gaps.text, "1: A\n2: (empty)");
	const line = question({ format: "find_mistake", mistakeStep: 2 });
	const right = buildAnswer(line, { step: 2, text: "Sign" }, "explain");
	assert.deepEqual([right.correct, right.text, compactAnswerForModel(right).pickedRightLine], [true, "Line 2: Sign", true]);
	const none = buildAnswer(line, { step: 0, text: "" }, "explain");
	assert.deepEqual([none.correct, none.text], [false, "No mistake"]);
	assert.equal(buildAnswer(question({ format: "find_mistake", mistakeStep: 0 }), { step: 0 }, "explain").correct, true);
	const code = buildAnswer(question({ format: "code" }), { text: "return 0" }, "explain");
	assert.equal(code.correct, undefined, "the tutor judges it");
	assert.equal(buildAnswer(line, { dontKnow: true }, "explain").step, undefined);
});

const debate = (answer?: PosedQuestion["answer"], nodeId = "n"): PosedQuestion => ({ tool: "explain", input: { format: "debate", nodeId, question: "Claim" }, answer });

test("a debate lasts at most four rounds and stops when the student ends it", () => {
	const said = { text: "Because" };
	assert.equal(debateRounds([debate(said), debate(said), debate()]).length, 3);
	assert.equal(debateRounds([debate(said), debate(said, "other"), debate(undefined, "other")]).length, 2, "another step is another debate");
	assert.equal(debateRounds([debate({ endedDebate: true }), debate()]).length, 1);
	assert.equal(debateProblem([debate(said), debate(said), debate(said)], debate()), undefined);
	assert.match(debateProblem([debate(said), debate(said), debate(said), debate(said)], debate())!, /over/);
	assert.match(debateProblem([debate({ endedDebate: true })], debate())!, /over/);
	assert.equal(debateProblem([debate({ endedDebate: true })], debate(undefined, "other")), undefined);
	const answer = buildAnswer(question({ format: "debate", debateRound: 4 }), { text: "Still true" }, "explain");
	assert.deepEqual(compactAnswerForModel(answer).debate, { round: 4, roundsLeft: 0 });
	const ended = buildAnswer(question({ format: "debate", debateRound: 2 }), { endedDebate: true }, "explain");
	assert.match(JSON.stringify(compactAnswerForModel(ended)), /ended the debate/);
});

const call = (id: string, name: string, args: object) => ({ id: "m" + id, role: "assistant", stopReason: "toolUse", content: [{ type: "toolCall", id, name, arguments: args }] }) as unknown as LhMessage;

test("asking another way is no answer, but the tutor replies to it", () => {
	const answer = askAsAnswer("explain", "Q", "fill_blanks");
	assert.equal(answer.dismissed, true);
	const seen = compactAnswerForModel(answer);
	assert.equal(seen.askAnotherWay, "fill_blanks");
	assert.equal("correct" in seen, false);
	const messages = [call("1", "explain", { format: "code", nodeId: "n", question: "Q" })];
	const result = newAnswerResult("1", "explain", { ...answer, tool: "explain" });
	assert.equal(nativeInputCause(result as never, messages as never), "learner");
	assert.equal(posedQuestionsOf([...messages, result])[0]!.answer!.dismissed, true);
	assert.deepEqual(answeredQuestions([...messages, result]), []);
	assert.equal(quizMetric("explain", answer), undefined);
});

test("only what the app marks is counted as right or wrong, and a debate is one question", () => {
	const build = (changes: Partial<QuestionData>, request: Parameters<typeof buildAnswer>[1]) => buildAnswer(question(changes), request, "explain");
	const gaps = build({ format: "fill_blanks", gaps: [{ accept: ["a"] }] }, { gaps: ["a"] });
	assert.deepEqual(quizMetric("explain", gaps), { result: "correct", kind: "check", note_is_question: false });
	assert.equal(quizMetric("recall", gaps)!.kind, "probe");
	const code = build({ format: "code" }, { text: "x" }), first = build({ format: "debate", debateRound: 1 }, { text: "x" }), second = build({ format: "debate", debateRound: 2 }, { text: "y" });
	for (const answer of [code, first, second]) assert.equal(quizMetric("explain", answer), undefined);
	assert.deepEqual([gaps, code, first, second].map(answer => questionFormat("explain", answer)), ["fill_blanks", "code", "debate", undefined]);
	assert.equal(questionFormat("recall", build({}, { dontKnow: true })), "free_text");
	assert.equal(questionFormat("probe", gaps), "choice");
	assert.equal(questionFormat("ask_user_question", gaps), undefined);
	assert.equal(questionFormat("explain", askAsAnswer("explain", "Q", "code")), undefined);
	const record = [gaps, code, first, second].map((answer, i) => newAnswerResult(String(i), "explain", answer));
	assert.deepEqual(answeredQuestions(record), [0, 1, 3]);
	assert.deepEqual(lessonExcerpt(record, 0), { question: "Q", answer: "1: a (correct)", reply: "" });
	assert.equal(lessonExcerpt(record, 1).answer, "x");
});

test("the tutor has both kinds of question, and debates only once teaching has started", async () => {
	const chat = { tree: { version: 1, nodes: [{ id: "n", title: "N" }], edges: [] }, messages: [] as LhMessage[] };
	const ctx = { chatId: "c", chatStore: { getChat: () => chat } } as never;
	const teach = teachQuestions(teachQuizToolFor(ctx), teachExplainToolFor(ctx), () => chat.messages);
	const probe = probeQuestions(probeQuizTool, probeExplainTool);
	const formats = (tool: { parameters: unknown }) => JSON.stringify((tool.parameters as { properties: { format: unknown } }).properties.format);
	assert.match(formats(teach.explain), /debate/);
	assert.doesNotMatch(formats(probe.recall) + probe.recall.description, /debate/);
	const pose = async (args: object) => (await teach.explain.execute("next", { type: "check", nodeId: "n", question: "Claim", details: "", correctAnswer: "Key", ...args } as never)) as unknown as { content: { text: string }[]; terminate?: boolean };
	assert.match(JSON.stringify(await pose({ format: "fill_blanks" })), /needs `blanks`/);
	const said = buildAnswer(question({ format: "debate", debateRound: 1 }), { text: "Yes" }, "explain");
	for (const id of ["1", "2", "3", "4"]) {
		assert.doesNotMatch(JSON.stringify(await pose({ format: "debate" })), /debate is over/, `round ${id}`);
		chat.messages.push(call(id, "explain", { format: "debate", nodeId: "n", question: "Claim" }), newAnswerResult(id, "explain", said));
	}
	assert.match(JSON.stringify(await pose({ format: "debate" })), /debate is over/);
	assert.doesNotMatch(JSON.stringify(await pose({ format: "own_words" })), /debate is over/);
	const cleaned = teach.explain.prepareArguments!({ question: "Q", format: "code", blanks: [], steps: null, mistakeStep: null, starterCode: "" }) as object;
	assert.deepEqual(Object.keys(cleaned).filter(key => ["blanks", "steps", "mistakeStep", "starterCode"].includes(key)), []);
	assert.equal(parseExplainInput({ type: "check", nodeId: "n", question: "Q", details: "", correctAnswer: "K", format: "find_mistake", steps: ["a"], mistakeStep: 1 }), undefined);
});
