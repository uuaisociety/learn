"use client";

import { useEffect, useState } from "react";

export async function debugApi<T>(path: string, method = "GET", body?: unknown): Promise<T> {
	let response: Response;
	try { response = await fetch("/api/hosted/debug/" + path, { method, cache: "no-store", ...(body !== undefined && { body: JSON.stringify(body), headers: { "content-type": "application/json" } }) }); }
	catch { throw new Error("No connection. Try again."); }
	const value = await response.json().catch(() => null) as { error?: unknown } | null;
	if (!response.ok || !value) throw new Error(typeof value?.error === "string" ? value.error : `The server answered ${response.status}.`);
	return value as T;
}

/** Loads one thing, and loads it again when `state` changes. The old value stays until the new one is here. */
export function usePart<T>(path: string, state: string) {
	const [part, setPart] = useState<{ value?: T; error?: string }>({});
	useEffect(() => {
		let current = true;
		debugApi<T>(path).then(value => { if (current) setPart({ value }); }, (error: Error) => { if (current) setPart(before => ({ ...before, error: error.message })); });
		return () => { current = false; };
	}, [path, state]);
	return part;
}
