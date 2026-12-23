/**
 * The tutorial's scripted mini-lesson (plan §8.1 item 5), "Why is the sky
 * blue?", built on the server for each tour. Every record has the shape the
 * real server writes (compare tests/fixtures/golden-data) and is made with the
 * same core helpers where one exists: the plan block with planBlocksFor, the
 * hand-over with newHandoffMessage, the map with graphSnapshot over in-memory
 * ledgers. So the real transcript, dock, plan and map render it exactly as they
 * render a live lesson. Nothing here touches the student's records.
 */
import { emptySourceOrganization, graphCostSummary, newGraphContextMessage, newHandoffMessage, newUserMessage, type GraphChain, type GraphNode, type LhMessage, type PlanTree, type QuestionAnswerData } from "../core/index.ts";
import { graphSnapshot, type GraphDeps } from "../core/graph.ts";
import { planBlocksFor } from "../core/plan-blocks.ts";
import { LESSON_TITLE, PLAN_CALL_ID, PREDICT_CALL, PROBE_CALL, PROBLEM_CALL, TEACHING_ID, TUTORIAL_CHAT_ID, type TutorialScript } from "../../lib/tutorial-lesson.ts";

type Assistant = Extract<LhMessage, { role: "assistant" }>;
type ToolCall = Extract<Assistant["content"][number], { type: "toolCall" }>;
const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };

class Clock {
	constructor(private at: number) {}
	next(step = 4_000) { this.at += step; return this.at; }
}

const text = (value: string) => ({ type: "text" as const, text: value });
const call = (id: string, name: string, args: Record<string, unknown>): ToolCall => ({ type: "toolCall", id, name, arguments: args as ToolCall["arguments"] });

export function buildTutorialScript(now = Date.now()): TutorialScript {
	const clock = new Clock(now - 10 * 60_000);
	const assistant = (id: string, content: Assistant["content"], stopReason: Assistant["stopReason"] = "stop"): LhMessage =>
		({ id, role: "assistant", content, api: "openai-completions", provider: "uuais", model: "tutor", usage, stopReason, timestamp: clock.next() }) as Assistant;
	const result = (id: string, callId: string, toolName: string, content: string, details: unknown): LhMessage =>
		({ id, role: "toolResult", toolCallId: callId, toolName, content: [text(content)], details, isError: false, timestamp: clock.next() }) as LhMessage;
	const user = (id: string, value: string): LhMessage => ({ ...newUserMessage(value), id, timestamp: clock.next() }) as LhMessage;

	// ── Stage 1: the prober asks what you know ──
	const probeOptions = [
		{ label: "Nothing yet", value: "nothing" },
		{ label: "Sunlight is made of many colours", value: "colours" },
		{ label: "It has something to do with light scattering in the air", value: "scattering" },
		{ label: "I could explain it to a friend", value: "explain" },
	];
	const probeQuestion = "What do you already know about why the sky is blue?";
	const opening = [
		user("tour_u1", "Why is the sky blue? I see it every day, but I've never understood it."),
		assistant("tour_a1", [
			text("Great question to start with. Before I explain anything, I'd like to find out what you already know, so I don't repeat what you know or skip past what you don't."),
			call(PROBE_CALL, "ask_user_question", { question: probeQuestion, details: "Pick the one closest to you. There's no wrong answer here.", options: probeOptions }),
		], "toolUse"),
	];
	const probeAnswer = {
		kind: "ask", tool: "ask_user_question", questionText: probeQuestion,
		options: probeOptions.map((o, i) => ({ index: i + 1, label: o.label })),
		dontKnow: false, answers: [{ label: probeOptions[1]!.label, value: probeOptions[1]!.value, index: 2 }],
		answeredAt: new Date(clock.next()).toISOString(),
	} as unknown as QuestionAnswerData;

	// ── Stage 2: the assessment, the lesson plan and a predict question ──
	const tree: PlanTree = {
		nodes: [
			{ id: "mix", title: "Sunlight mixes all colours" },
			{ id: "wave", title: "Each colour has its own wavelength" },
			{ id: "scatter", title: "Air scatters short waves most" },
			{ id: "blue", title: "So the sky looks blue" },
			{ id: "sunset", title: "Sunsets look red" },
		],
		edges: [{ from: "mix", to: "wave" }, { from: "wave", to: "scatter" }, { from: "scatter", to: "blue" }, { from: "scatter", to: "sunset" }],
		version: 1,
	} as PlanTree;
	const mermaid = ["graph TD", ...tree.edges.map(e => {
		const title = (id: string) => tree.nodes.find(n => n.id === id)!.title;
		return `  ${e.from}[${title(e.from)}] --> ${e.to}[${title(e.to)}]`;
	})].join("\n");
	const predictOptions = [{ label: "Red", value: "red" }, { label: "Yellow", value: "yellow" }, { label: "Green", value: "green" }, { label: "Blue", value: "blue" }];
	const predictQuestion = "Air sends some sunlight off sideways, toward your eyes. Which colour do you think it sends sideways the most?";
	const predictExplanation = "Blue. The molecules in air scatter short wavelengths much more strongly than long ones, and blue light has a short wavelength.";
	const prober = [
		assistant("tour_a2", [
			text("Thanks, that helps. You already have an important piece: sunlight is a mix of colours. I'll build on that."),
			call("call_tour_done", "probe_done", { assessment: {
				strands: [{ strand: "Light and colour", assessment: "Knows that sunlight contains many colours. Has not met wavelength or scattering yet." }],
				summary: "Start from the colours in sunlight, then teach wavelength and scattering.",
			} }),
		], "toolUse"),
		result("tour_r2", "call_tour_done", "probe_done", "Assessment recorded.", { ok: true }),
		{ ...newHandoffMessage(TUTORIAL_CHAT_ID), timestamp: clock.next(500) } as LhMessage,
	];
	const teacher = [
		assistant("tour_a3", [
			text("Here's the route I'll take. Each box is one idea, and the arrows show which ideas build on which. We'll go one step at a time, and I'll keep checking that each step makes sense to you."),
			call(PLAN_CALL_ID, "plan_init", { mermaid }),
		], "toolUse"),
		result("tour_r3", PLAN_CALL_ID, "plan_init", JSON.stringify({ ok: true, nodeIds: tree.nodes.map(n => n.id) }), { ok: true, tree }),
		assistant("tour_a4", [
			text("Let's start with a prediction. Don't worry about getting it right: committing to a guess first makes the explanation stick much better."),
			call(PREDICT_CALL, "quiz", { type: "predict", nodeId: "scatter", question: predictQuestion, details: "Pick one, then say how sure you are.", options: predictOptions, correctAnswer: "blue", explanation: predictExplanation }),
		], "toolUse"),
	];
	const transcript = [...opening, ...prober, ...teacher];
	// The plan block is appended when the turn is saved, exactly as the server does.
	const blocks = planBlocksFor(transcript, teacher, tree, transcript).map(block => ({ ...block, id: "tour_pb", timestamp: clock.next(200) }) as LhMessage);
	const plan = [...prober, ...teacher, ...blocks];
	const predictAnswer = {
		kind: "quiz", tool: "quiz", questionType: "predict", questionText: predictQuestion,
		options: predictOptions.map((o, i) => ({ index: i + 1, label: o.label })),
		dontKnow: false, answers: [{ label: "Blue", value: "blue", index: 4 }],
		answeredAt: new Date(clock.next()).toISOString(), correctIndices: [4], explanation: predictExplanation,
		correct: true, confidence: 70,
	} as unknown as QuestionAnswerData;

	// ── Stage 3: the teaching ──
	const teachingText = (opener: string) => [
		opener,
		"",
		"Sunlight looks white, but it's a mix of every colour of the rainbow. Each colour is a wave with its own **wavelength**: red light has long waves and blue light has short ones.",
		"",
		"On its way down, sunlight meets the tiny molecules that make up air. They send some of the light off in new directions. This is called **scattering**, and air molecules scatter short waves far more than long ones: blue light is scattered several times more strongly than red.",
		"",
		"```plot",
		JSON.stringify({
			title: "Relative scattering strength by wavelength (nm)",
			x: [380, 750],
			functions: [{ fn: "(450/x)^4", label: "Scattering relative to blue light" }],
			points: [{ x: 450, y: 1, label: "Blue" }, { x: 650, y: (450 / 650) ** 4, label: "Red" }],
		}),
		"```",
		"",
		"I'll draw graphs when they help you see a pattern, like how sharply scattering drops from blue to red.",
		"",
		"So whichever part of the sky you look at, away from the Sun, you see sunlight that has been scattered toward you, and most of that light is blue. That's why the sky looks blue.",
	].join("\n");
	const teaching = {
		correct: [assistant(TEACHING_ID, [text(teachingText("Yes, blue. Here's why."))])],
		wrong: [assistant(TEACHING_ID, [text(teachingText("Good guess, but it's blue. Here's why."))])],
	};

	// ── The knowledge map, before and after the second part of the lesson ──
	const at = new Date(clock.next()).toISOString();
	const point = [{ chatId: TUTORIAL_CHAT_ID, messageId: TEACHING_ID }];
	const node = (id: string, name: string, statement: string): GraphNode => ({ id, name, statement, aliases: [], createdAt: at, provenance: point }) as GraphNode;
	const chain = (id: string, premises: string[], conclusion: string): GraphChain => ({ id, premises, conclusion, createdAt: at, provenance: point }) as GraphChain;
	const first = [
		node("n_tour_mix", "Sunlight is a mix of colours", "White sunlight contains every colour of the rainbow, mixed together."),
		node("n_tour_wave", "Colour depends on wavelength", "Each colour of light is a wave with its own wavelength: red is long, blue is short."),
		node("n_tour_air", "Air scatters light", "The molecules in air send some sunlight off in new directions."),
	];
	const later = [
		node("n_tour_short", "Short waves scatter most", "Air molecules scatter short wavelengths, like blue, far more strongly than long ones, like red."),
		node("n_tour_blue", "The sky looks blue", "Light scattered toward us from all over the sky is mostly blue, so the sky looks blue."),
		node("n_tour_sunset", "Sunsets look red", "At sunset light crosses much more air, so most of the blue is scattered away and mostly red and orange reach us."),
	];
	const firstChains = [chain("arg_tour_1", ["n_tour_mix"], "n_tour_wave")];
	const laterChains = [
		chain("arg_tour_2", ["n_tour_wave", "n_tour_air"], "n_tour_short"),
		chain("arg_tour_3", ["n_tour_short"], "n_tour_blue"),
		chain("arg_tour_4", ["n_tour_short"], "n_tour_sunset"),
	];
	// Resting positions, so the map opens tidy (top: what the student knew; bottom: what's new).
	const layout: Record<string, { x: number; y: number }> = {
		n_tour_mix: { x: -170, y: -250 }, n_tour_wave: { x: -170, y: -100 }, n_tour_air: { x: 170, y: -100 },
		arg_tour_2: { x: 0, y: 20 }, n_tour_short: { x: 0, y: 130 }, n_tour_blue: { x: -170, y: 270 }, n_tour_sunset: { x: 170, y: 270 },
	};
	const snapshot = (nodes: GraphNode[], chains: GraphChain[]) => graphSnapshot({
		graphStore: {
			readNodes: () => nodes, readChains: () => chains, readSources: () => [],
			readPositions: () => Object.fromEntries(Object.entries(layout).filter(([id]) => nodes.some(n => n.id === id) || chains.some(c => c.id === id))),
		},
		chatStore: { getChat: (id: string) => (id === TUTORIAL_CHAT_ID ? { id, title: LESSON_TITLE } : null) },
	} as unknown as GraphDeps);
	const graph = { before: snapshot(first, firstChains), after: snapshot([...first, ...later], [...firstChains, ...laterChains]) };

	// ── Practice ──
	const picks = later.filter(n => n.id !== "n_tour_blue").map(n => ({ id: n.id, name: n.name, statement: n.statement }));
	const practice = [
		{ ...newGraphContextMessage(picks, ["Short waves scatter most → Sunsets look red"]), id: "tour_p0", timestamp: clock.next() } as LhMessage,
		user("tour_p1", "Give me a practice problem on why the sky is blue."),
		assistant("tour_p2", [
			text("Here's one to try. Think out loud in the box below: I read your working, not just your final answer."),
			call(PROBLEM_CALL, "problem", {
				statement: "At sunset the Sun is low in the sky, so its light travels through much more air before it reaches you. Using what you know about scattering, explain why the setting Sun looks orange or red.",
				mode: "composition", target: ["n_tour_sunset"],
				modelSolution: "The long path through the air scatters most of the blue light out of the direct beam before it reaches you. What's left is mostly the long wavelengths: red and orange.",
			}),
		], "toolUse"),
		result("tour_p3", PROBLEM_CALL, "problem", "Problem posed — the turn ends here; the learner's thinking traces and answer commits arrive as labeled messages.", null),
	];

	const costs = graphCostSummary({ chats: [], sources: [] }, () => null);
	const sources = { organization: emptySourceOrganization(), sources: [{ id: TUTORIAL_CHAT_ID, kind: "chat" as const, chatKind: "teach" as const, label: LESSON_TITLE, createdAt: at }] };
	return { opening, probeAnswer, plan, predictAnswer, teaching, practice, graph, sources, costs };
}
