/** Room for the files being received or waiting to be read, for the whole
 * server. A lecture hall that uploads at once must not fill its memory, so a
 * request is turned away before its body is read, and the page tries again. */
const ROOM = 150 * 1024 * 1024;
const taken = (globalThis as typeof globalThis & { __uuaisReceiving?: { bytes: number } }).__uuaisReceiving ??= { bytes: 0 };

export async function admitted(request: Request, max: number, run: () => Promise<Response>): Promise<Response> {
	const length = Number(request.headers.get("content-length"));
	const bytes = Math.min(length > 0 ? length : max, max);
	if (taken.bytes + bytes > ROOM) {
		void request.body?.cancel().catch(() => {});
		return Response.json({ error: "busy" }, { status: 503 });
	}
	taken.bytes += bytes;
	try { return await run(); }
	finally { taken.bytes -= bytes; }
}
