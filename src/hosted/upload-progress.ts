import { failureInfo, reportFailure } from "./errors.ts";

/** Called when a file's turn comes (no numbers yet), and before each page of a PDF. */
export type OnPage = (page?: number, of?: number) => void;

/**
 * Reading a long PDF takes a while. A page that asks for lines gets one per
 * page read, and then the answer it would otherwise have got:
 *   {"page":14,"of":40}
 *   {"status":201,"body":{…}}
 * A request refused before its file is read is answered as usual.
 */
export async function withProgress(request: Request, run: (onPage: OnPage) => Promise<Response>): Promise<Response> {
	if (request.headers.get("accept") !== "application/x-ndjson") return run(() => {});
	const encoder = new TextEncoder();
	let stream!: ReadableStreamDefaultController<Uint8Array>;
	const lines = new ReadableStream<Uint8Array>({ start(controller) { stream = controller; } });
	const send = (line: object) => { try { stream.enqueue(encoder.encode(JSON.stringify(line) + "\n")); } catch { /* the student left */ } };
	let begin!: () => void;
	const begun = new Promise<null>(resolve => { begin = () => resolve(null); });
	const answer = run((page, of) => { send(page ? { page, of } : {}); begin(); });
	const early = await Promise.race([answer, begun]);
	if (early) return early;
	void answer.then(async response => send({ status: response.status, body: await response.json() }), error => {
		send({ status: 500, body: { error: reportFailure(new URL(request.url).pathname, failureInfo(error)) } });
	}).finally(() => { try { stream.close(); } catch { /* the student left */ } });
	return new Response(lines, { headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store" } });
}
