// js-yaml 4 ships no types. Only the calls src/hosted/atlas.ts makes are declared.
declare module "js-yaml" {
	export const CORE_SCHEMA: unknown;
	export function load(text: string, options?: { schema?: unknown; filename?: string }): unknown;
}
