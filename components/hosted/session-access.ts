// EventSource hides HTTP status. Its error handler probes a small keyed
// route through the same gate as ordinary browser requests.
export function probeSession() {
	void fetch("/api/models", { cache: "no-store" }).catch(() => {});
}

export function accessTarget(status: number, header: string | null, current: URL) {
	if (status !== 423 && status !== 401) return;
	const path = status === 423 ? "/gw/unlock" : "/gw/signin";
	const target = new URL(path, current);
	if (status === 423 && header) {
		try {
			const suggested = new URL(header, current);
			if (suggested.origin === current.origin && suggested.pathname === path) target.search = suggested.search;
		} catch { /* Fall back to the local unlock page. */ }
	}
	if (!target.searchParams.has("next")) target.searchParams.set("next", current.pathname + current.search + current.hash);
	return target.pathname + target.search;
}

let leaving = false;
export function redirectForAccess(status: number, header: string | null = null) {
	if (leaving || typeof window === "undefined") return;
	const target = accessTarget(status, header, new URL(window.location.href));
	if (!target) return;
	leaving = true;
	window.dispatchEvent(new Event("uuais:leaving"));
	window.location.replace(target);
}

export function installAccessGuard() {
	const request = window.fetch;
	window.fetch = async (input, init) => {
		const url = new URL(input instanceof Request ? input.url : String(input), document.baseURI);
		const api = url.origin === location.origin && url.pathname.startsWith("/api/");
		// Cookies can change in another tab while this document still holds a draft.
		const scope = api && document.body?.dataset.draftScope;
		if (scope) {
			const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
			headers.set("x-lh-page-scope", scope);
			init = { ...init, headers };
		}
		const response = await request.call(window, input, init);
		if (api && (response.status === 401 || response.status === 423))
			redirectForAccess(response.status, response.headers.get("x-uuais-unlock-url"));
		return response;
	};
}

export function registerDraft(read: () => string, restore: (value: string) => void, slot = "") {
	// Bind to the signed-in account as well as the page. A different student
	// signing in on the same tab must never inherit the previous draft.
	const scope = document.body.dataset.draftScope;
	if (!scope) return;
	const key = "uuais:draft:" + scope + ":" + location.pathname + location.search + slot;
	try {
		const value = sessionStorage.getItem(key);
		if (value) {
			sessionStorage.removeItem(key);
			restore(value);
		}
	} catch { /* Storage can be disabled. Never block unlocking. */ }
	const save = () => {
		try {
			const draft = read();
			if (draft) sessionStorage.setItem(key, draft);
		} catch { /* Best effort in private browsing. */ }
	};
	window.addEventListener("uuais:leaving", save);
	return () => window.removeEventListener("uuais:leaving", save);
}
