import { mergeFindings } from "../core/graph.ts";
import type { GraphStore } from "../core/ports.ts";
import { hosted } from "./auth.ts";
import { access } from "./db.ts";

// The upstream merger appends one line at a time. Materialize each encrypted
// ledger once and commit the complete batch with its coverage checkpoint.
export const commitFindings: typeof mergeFindings = (id, findings, verdicts, deps, source) => {
	if (!hosted()) return mergeFindings(id, findings, verdicts, deps, source);
	return access(() => {
		const store = deps.graphStore;
		const batch = {
			nodes: store.readNodes(), chains: store.readChains(),
			coverage: store.readCoverage(), checkpoints: store.readCheckpoints(),
		};
		const graphStore: GraphStore = {
			...store,
			readNodes: () => batch.nodes,
			readChains: () => batch.chains,
			readCoverage: () => batch.coverage,
			readCheckpoints: () => batch.checkpoints,
			appendNode: row => batch.nodes.push(row),
			appendChain: row => batch.chains.push(row),
			appendCoverage: row => batch.coverage.push(row),
			appendCheckpoint: row => batch.checkpoints.push(row),
			rewriteLedgers: next => Object.assign(batch, next),
		};
		const result = mergeFindings(id, findings, verdicts, { ...deps, graphStore }, source);
		store.rewriteLedgers(batch);
		return result;
	});
};
