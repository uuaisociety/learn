/** XMLHttpRequest for page tests, answered by the test's own fetch. Everything
 * is reported as sent at once, and an answer in lines arrives line by line. */
export class FetchXhr {
	status = 0;
	responseText = "";
	onload?: () => void;
	onerror?: () => void;
	onabort?: () => void;
	onprogress?: () => void;
	upload: { onprogress?: (event: { lengthComputable: true; loaded: number; total: number }) => void; onload?: () => void } = {};
	private url = "";
	private sent: Record<string, string> = {};
	private received?: Headers;
	private controller = new AbortController();

	open(_method: string, url: string) { this.url = url; }
	setRequestHeader(name: string, value: string) { this.sent[name] = value; }
	getResponseHeader(name: string) { return this.received?.get(name) ?? null; }
	abort() { this.controller.abort(); this.onabort?.(); }
	async send(body: FormData) {
		try {
			const { signal } = this.controller;
			this.upload.onprogress?.({ lengthComputable: true, loaded: 1, total: 2 });
			const pending = globalThis.fetch(this.url, { method: "POST", body, headers: this.sent, signal });
			this.upload.onload?.();
			const response = await pending;
			this.status = response.status;
			this.received = response.headers;
			const decoder = new TextDecoder();
			for await (const chunk of (response.body ?? []) as unknown as AsyncIterable<Uint8Array>) {
				if (signal.aborted) return;
				this.responseText += decoder.decode(chunk, { stream: true });
				this.onprogress?.();
			}
			if (!signal.aborted) this.onload?.();
		} catch { if (!this.controller.signal.aborted) this.onerror?.(); }
	}
}
