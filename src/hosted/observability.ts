import { randomBytes } from "node:crypto";
import type { ServerResponse } from "node:http";
import { route } from "./errors.ts";

// Manual OTLP/HTTP JSON, deliberately without automatic resource detection,
// trace propagation, HTTP instrumentors, exception recording or log capture.
const scope = { name: "uuais.hosted" };
const resource = { attributes: [{ key: "service.name", value: { stringValue: scope.name } }] };
const inference = "/ai/v1/chat/completions";
type Sample = { route: string; start: number; end: number; status: number; input?: number; output?: number };
const nanos = (ms: number) => String(BigInt(ms) * 1_000_000n);
const integer = (key: string, value: number) => ({ key, value: { intValue: String(value) } });
function attributes(row: Sample) {
	return [
		{ key: "http.route", value: { stringValue: row.route } },
		...(row.status ? [integer("http.response.status_code", row.status)] : []),
	];
}

function span(row: Sample) {
	return {
		traceId: randomBytes(16).toString("hex"), spanId: randomBytes(8).toString("hex"),
		name: row.route, kind: row.route === inference ? 3 : 2,
		startTimeUnixNano: nanos(row.start), endTimeUnixNano: nanos(row.end),
		attributes: [...attributes(row), ...(row.input === undefined ? [] : [
			integer("gen_ai.usage.input_tokens", row.input), integer("gen_ai.usage.output_tokens", row.output!),
		])],
		status: { code: !row.status || row.status >= 500 ? 2 : 0 },
	};
}

function metrics(rows: Sample[], from: number, to: number) {
	// One delta point per route/status per interval, without a time series
	// per request. A bucketless histogram carries the count and total time.
	const groups = new Map<string, Sample[]>();
	for (const row of rows) {
		const key = row.route + ":" + row.status;
		const group = groups.get(key) ?? [];
		group.push(row);
		groups.set(key, group);
	}
	const points = [...groups.values()].map(group => ({
		group, point: { attributes: attributes(group[0]!), startTimeUnixNano: nanos(from), timeUnixNano: nanos(to) },
	}));
	const tokens = (field: "input" | "output") => ({
		name: "uuais." + field + "_tokens", unit: "{token}",
		sum: { aggregationTemporality: 1, isMonotonic: true,
			dataPoints: points.filter(({ group }) => group[0]!.route === inference).map(({ group, point }) =>
				({ ...point, asInt: String(group.reduce((sum, row) => sum + (row[field] ?? 0), 0)) })),
		},
	});
	return [
		{ name: "uuais.request.duration", unit: "ms", histogram: { aggregationTemporality: 1,
			dataPoints: points.map(({ group, point }) => ({
				...point, count: String(group.length), bucketCounts: [String(group.length)],
				sum: group.reduce((sum, row) => sum + row.end - row.start, 0),
			})),
		} },
		...(rows.some(row => row.route === inference) ? [tokens("input"), tokens("output")] : []),
	];
}

function endpoint(raw: string | undefined) {
	if (!raw) return;
	try {
		const url = new URL(raw);
		if (["https:", "http:"].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash)
			return url.href.replace(/\/$/, "");
	} catch { /* Never log the supplied URL. */ }
	throw new Error("Invalid hosted telemetry destination");
}

async function post(url: string, body: unknown) {
	try {
		const response = await fetch(url, {
			method: "POST", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(2000),
			headers: { "content-type": "application/json" }, body: JSON.stringify(body),
		});
		await response.body?.cancel();
	} catch { /* Best effort only. Never log a transport error or retry on the student path. */ }
}

export function startObservability() {
	const collector = endpoint(process.env.OTEL_EXPORTER_OTLP_ENDPOINT);
	const webhook = endpoint(process.env.UUAIS_ERROR_DSN);
	if (!collector && !webhook) return;
	const queue: Sample[] = [];
	let since = Date.now();
	function record(row: Sample) {
		if (queue.length < 512 && (collector || row.status >= 500 || !row.status)) queue.push(row);
	}
	async function flush() {
		if (!queue.length) return;
		const rows = queue.splice(0);
		const from = since;
		since = Date.now();
		const sends = [];
		if (collector) {
			sends.push(post(collector + "/v1/traces", { resourceSpans: [{ resource, scopeSpans: [{ scope, spans: rows.map(span) }] }] }));
			sends.push(post(collector + "/v1/metrics", { resourceMetrics: [{ resource, scopeMetrics: [{ scope, metrics: metrics(rows, from, since) }] }] }));
		}
		if (webhook) {
			const errors = rows.filter(row => row.status >= 500 || !row.status)
				.map(row => ({ route: row.route, status: row.status, durationMs: row.end - row.start }));
			if (errors.length) sends.push(post(webhook, { errors }));
		}
		await Promise.all(sends);
	}
	// The interval is created at server startup, outside every tenant scope.
	let inFlight: Promise<void> | undefined;
	const timer = setInterval(() => { inFlight = flush(); }, 5000).unref();
	const shared = globalThis as typeof globalThis & { __uuaisInference?: InferenceReporter };
	shared.__uuaisInference = (start, status, input, output) => {
		const count = (n: number) => Number.isSafeInteger(n) && n >= 0 ? n : 0;
		record({ route: inference, start, end: Date.now(), status, input: count(input), output: count(output) });
	};
	return {
		request(path: string, response: ServerResponse) {
			const name = route(path.split("?")[0]!);
			const start = Date.now();
			response.once("close", () => record({
				route: name, start, end: Date.now(), status: response.writableFinished ? response.statusCode : 499,
			}));
		},
		async close() {
			clearInterval(timer);
			delete shared.__uuaisInference;
			await Promise.all([inFlight, flush()]);
		},
	};
}

// The custom server and the Next provider live in different bundles.
export type InferenceReporter = (start: number, status: number, input: number, output: number) => void;
