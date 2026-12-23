import { dash, FigureFrame, tone, useFrame } from "./frame";
import type { ChartSpec, Range } from "./spec";

export function Chart({ spec, y, displayOnly }: { spec: ChartSpec; y: Range; displayOnly: boolean }) {
	const { title, labels, series, yLabel } = spec;
	const frame = useFrame(y);
	const { left, right, px, py } = frame;
	const bars = spec.type === "bar";
	const step = (right - left) / labels.length;
	const center = (i: number) => px((i + 0.5) / labels.length);
	const barWidth = Math.min(44, step * 0.76 / series.length);
	const stride = Math.max(1, Math.ceil(58 / step));
	const limit = Math.max(3, Math.floor((step * stride - 8) / 8));
	const axis = labels.flatMap((label, i) => i % stride ? [] : [{
		x: center(i), text: label.length > limit ? label.slice(0, limit - 1) + "…" : label,
	}]);
	const description = [title, yLabel, ...labels.map((label, i) =>
		[label, ...series.map(s => `${s.name} ${s.data[i]}`)].join(", "))].filter(Boolean).join(". ");
	return (
		<FigureFrame frame={frame} title={title} description={description} names={series.map(s => s.name)}
			yLabel={yLabel} labels={axis} bars={bars}
			probe={displayOnly ? undefined : {
				steps: labels.length - 1, position: center, indexAt: t => Math.floor(t * labels.length),
				read: i => ({ heading: labels[i]!, values: series.map(s => s.data[i]!) }),
			}}>
			{series.map(({ data }, i) => <g key={i} fill={tone(i)}>
				{!bars && <polyline fill="none" stroke={tone(i)} strokeWidth={2.25} strokeDasharray={dash(i)}
					points={data.map((v, j) => `${center(j)},${py(v)}`).join(" ")} />}
				{data.map((v, j) => bars ?
					<rect key={j} x={center(j) + (i - series.length / 2) * barWidth + 0.5} width={barWidth - 1}
						y={Math.min(py(v), py(0))} height={Math.abs(py(v) - py(0))} /> :
					<circle key={j} cx={center(j)} cy={py(v)} r={3.5} stroke="var(--background)" strokeWidth={1.5} />)}
			</g>)}
		</FigureFrame>
	);
}
