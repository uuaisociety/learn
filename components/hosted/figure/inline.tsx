import { useMemo, type ReactNode } from "react";
import { Chart } from "./chart";
import { Plot } from "./plot";
import { paddedRange, samplePlot } from "./sampling";
import { parseFigure } from "./spec";

function renderFigure(kind: "plot" | "chart", source: string, displayOnly: boolean) {
	const result = parseFigure(kind, source);
	if ("error" in result) return result;
	const spec = result.value;
	if ("series" in spec) {
		const y = paddedRange(spec.series.flatMap(s => s.data), spec.type === "bar");
		if (!y) return { error: "The values are outside the supported range." };
		return <Chart spec={spec} y={y} displayOnly={displayOnly} />;
	}
	const data = samplePlot(spec);
	if ("error" in data) return data;
	return <Plot spec={spec} data={data.value} displayOnly={displayOnly} />;
}

type Props = {
	kind: "plot" | "chart"; source: string; incomplete: boolean; displayOnly: boolean;
	getSource: () => string; corner: ReactNode;
};

export function FigureInline({ kind, source, incomplete, displayOnly, getSource, corner }: Props) {
	const figure = useMemo(() => incomplete ? null : renderFigure(kind, source, displayOnly), [kind, source, incomplete, displayOnly]);
	if (!figure) return (
		<div data-testid="md-figure" className="my-4 flex justify-center p-4" aria-busy="true">
			<span className="inline-block size-4 rounded-full border border-current border-b-2 text-muted-foreground motion-safe:animate-spin" />
		</div>
	);
	return (
		<div data-testid="md-figure" data-selection-markdown={displayOnly ? undefined : getSource()} className="group/md relative my-4">
			{"error" in figure ? <div data-streamdown="figure-error" className="rounded-xl border bg-card p-4 text-sm">
				<div className="pr-6 font-medium">Couldn't draw this figure</div>
				<div className="mt-1 text-muted-foreground">{figure.error}</div>
				{displayOnly ? null : <details className="mt-2">
					<summary className="cursor-pointer">Show figure source</summary>
					<pre className="mt-2 overflow-x-auto rounded-md bg-muted p-3 font-mono text-xs">{source}</pre>
				</details>}
			</div> : figure}
			{!displayOnly && corner}
		</div>
	);
}
