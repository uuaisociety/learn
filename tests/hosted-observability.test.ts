import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { normalizeContext } from "@earendil-works/pi-ai";
import { newUserMessage } from "../src/core/native-messages.ts";
import { startObservability } from "../src/hosted/observability.ts";
import { lease } from "../src/hosted/tenant.ts";

test("opt-in OTLP and error hook export only route groups, timing, statuses and Pi counts", async t => {
	delete process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
	delete process.env.UUAIS_ERROR_DSN;
	assert.equal(startObservability(), undefined);
	const received = new Map<string, string[]>();
	const collector = createServer(async (req, res) => {
		const chunks = [];
		for await (const chunk of req) chunks.push(chunk);
		if (req.url === "/ai/v1/chat/completions") {
			res.writeHead(200, { "content-type": "text/event-stream" });
			const event = { id: "private-result", model: "private-model",
				choices: [{ index: 0, delta: { role: "assistant", content: "private-answer" }, finish_reason: "stop" }],
				usage: { prompt_tokens: 31, completion_tokens: 7, total_tokens: 38 } };
			res.end("data: " + JSON.stringify(event) + "\n\ndata: [DONE]\n\n");
			return;
		}
		assert.equal(req.headers["content-type"], "application/json");
		assert.equal(req.headers["x-uuais-app-auth"], undefined);
		assert.equal(req.headers.authorization, undefined);
		const batches = received.get(req.url!) ?? [];
		batches.push(Buffer.concat(chunks).toString());
		received.set(req.url!, batches);
		res.end("{}");
	});
	collector.listen(0, "127.0.0.1");
	await once(collector, "listening");
	t.after(() => { collector.close(); });
	const origin = "http://127.0.0.1:" + (collector.address() as AddressInfo).port;
	Object.assign(process.env, {
		UUAIS_HOSTED: "1", UUAIS_GATEWAY_INTERNAL_URL: origin, UUAIS_APP_HMAC_SECRET: randomBytes(32).toString("base64url"),
		OTEL_EXPORTER_OTLP_ENDPOINT: origin + "/otel/", UUAIS_ERROR_DSN: origin + "/errors",
	});
	Object.assign(globalThis, { __uuaisPolicy: { models: { tutor: { id: "private-model" } }, allowlist: ["private-model"] } });
	let observer = startObservability()!;
	const app = createServer((req, res) => {
		observer.request(req.url!, res);
		res.writeHead(500, { "x-secret": "private-header" }).end("private-error");
	});
	app.listen(0, "127.0.0.1");
	await once(app, "listening");
	t.after(() => { app.close(); });
	const url = "http://127.0.0.1:" + (app.address() as AddressInfo).port;
	await (await fetch(url + "/api/chats/private-chat?key=private-query", {
		method: "POST", headers: { authorization: "private-key" }, body: "private-body",
	})).text();
	const { piEngineForSpec } = await import("../src/agent/models.ts");
	const tenant = lease("private-uid", randomBytes(32), 30_000);
	try {
		await tenant.run(async () => {
			const engine = piEngineForSpec({ provider: "uuais", id: "private-model" }, false, undefined, undefined, undefined, undefined, undefined, "tutor");
			const stream = await engine.streamFn(engine.model, normalizeContext({ messages: [newUserMessage("private-question")] }), { sessionId: "private-chat" });
			assert.equal((await stream.result()).stopReason, "stop");
		});
	} finally { tenant.release(); await observer.close(); }
	assert.equal(received.size, 3);
	assert.doesNotMatch([...received.values()].join(""), /private-|x-uuais|authorization|prompt|header|uid|stack/i);
	const spans = received.get("/otel/v1/traces")!.flatMap(batch => JSON.parse(batch).resourceSpans[0].scopeSpans[0].spans);
	assert.deepEqual(spans.map((s: { name: string }) => s.name), ["/api/chats", "/ai/v1/chat/completions"]);
	assert.match(spans[0].traceId, /^[a-f0-9]{32}$/);
	const metrics = received.get("/otel/v1/metrics")!.flatMap(batch => JSON.parse(batch).resourceMetrics[0].scopeMetrics[0].metrics);
	assert.equal(metrics.flatMap(metric => metric.histogram?.dataPoints ?? []).length, 2);
	assert.equal(metrics.find(metric => metric.name === "uuais.input_tokens").sum.dataPoints[0].asInt, "31");
	assert.equal(metrics.find(metric => metric.name === "uuais.output_tokens").sum.dataPoints[0].asInt, "7");
	const { errors } = JSON.parse(received.get("/errors")![0]!);
	assert.deepEqual(errors, [{ route: "/api/chats", status: 500, durationMs: errors[0].durationMs }]);
	received.clear();
	delete process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
	observer = startObservability()!;
	await (await fetch(url + "/internal/users/private-uid/erase")).text();
	await observer.close();
	assert.deepEqual([...received.keys()], ["/errors"]);
	assert.equal(JSON.parse(received.get("/errors")![0]!).errors[0].route, "/internal/users");
});
