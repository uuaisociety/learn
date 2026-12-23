import { dash, FigureFrame, numberText, ticks, tone, useFrame } from "./frame";
import { at, fraction, type SampledPlot, STEPS } from "./sampling";
import type { PlotSpec } from "./spec";

export function Plot({ spec, data, displayOnly }: { spec: PlotSpec; data: SampledPlot; displayOnly: boolean }) {
	const { title, functions, points, x } = spec;
	const frame = useFrame(data.y);
	const { px, py, right, left, top, bottom } = frame;
	const horizontal = (v: number) => px(fraction(x, v));
	const pointText = (p: PlotSpec["points"][number]) => `${p.label ?? ""} (${numberText(p.x)}, ${numberText(p.y)})`.trim();
	const description = [title, ...functions.map(f => f.label === f.fn ? f.fn : `${f.label} = ${f.fn}`), ...points.map(pointText)].join(". ");
	const labels = ticks(x, Math.floor((right - left) / 62)).map(n => ({ x: horizontal(n), text: numberText(n) }));
	return (
		<FigureFrame frame={frame} title={title} description={description} labels={labels} names={functions.map(f => f.label)}
			probe={displayOnly ? undefined : {
				steps: STEPS, position: i => px(i / STEPS), indexAt: t => Math.round(t * STEPS),
				read(i) {
					const value = at(x, i / STEPS);
					const nearest = points.reduce<typeof points[number] | undefined>((best, p) =>
						!best || Math.abs(p.x - value) < Math.abs(best.x - value) ? p : best, undefined);
					return {
						heading: `x = ${numberText(value)}`, values: functions.map(f => f.evaluate(value)),
						point: nearest && `Nearest: ${pointText(nearest)}`,
					};
				},
			}}
			annotations={points.map((p, i) => {
				const cx = horizontal(p.x), cy = py(p.y);
				if (cx < left || cx > right || cy < top || cy > bottom) return null;
				const label = p.label ?? pointText(p);
				const flip = cx + label.length * 7 + 12 > right;
				return <g key={i} fill="var(--foreground)" stroke="var(--background)" paintOrder="stroke">
					<circle cx={cx} cy={cy} r={4} strokeWidth={3} />
					<text x={cx + (flip ? -8 : 8)} y={cy + (cy < top + 20 ? 16 : -9)}
						textAnchor={flip ? "end" : "start"} fontSize={13} fontWeight={550} strokeWidth={4}>{label}</text>
				</g>;
			})}>
			{data.curves.map((segments, i) => <path key={i} fill="none" stroke={tone(i)} strokeWidth={2.25}
				strokeDasharray={dash(i)} strokeLinejoin="round" d={segments.map(line => line.map(([x, y], j) => {
					// Limit off-screen coordinates at poles before serialising the path.
					const v = Math.max(-1e5, Math.min(1e5, py(y)));
					return `${j ? "L" : "M"}${horizontal(x).toFixed(2)},${v.toFixed(2)}`;
				}).join("")).join("")} />)}
		</FigureFrame>
	);
}
