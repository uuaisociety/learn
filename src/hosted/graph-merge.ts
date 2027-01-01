import { mergeFindings } from "../core/graph.ts";
import type { CoverageLedger, GraphStore } from "../core/ports.ts";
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
			checkpoints: store.readCheckpoints(),
		};
		const graphStore: GraphStore = {
			...store,
			readNodes: () => batch.nodes,
			readChains: () => batch.chains,
			readCheckpoints: () => batch.checkpoints,
			appendNode: row => batch.nodes.push(row),
			appendChain: row => batch.chains.push(row),
			appendCheckpoint: row => batch.checkpoints.push(row),
			rewriteLedgers: next => Object.assign(batch, next),
		};
		const rows = deps.coverage.read();
		const coverage: CoverageLedger = { ...deps.coverage, read: () => rows, append: row => rows.push(row) };
		const result = mergeFindings(id, findings, verdicts, { ...deps, graphStore, coverage }, source);
		store.rewriteLedgers(batch);
		deps.coverage.rewrite(rows);
		return result;
	});
};
