import { useId, useRef, useState, useEffect, type ReactNode, type PointerEvent } from "react";
import { fraction } from "./sampling";
import type { Range } from "./spec";

const ink = "var(--foreground)";
const muted = "var(--muted-foreground)";
export const tone = (i: number) => i === 0 ? ink : `color-mix(in oklab, ${ink} ${[100, 25, 60, 0][i]}%, ${muted})`;
export const dash = (i: number) => [undefined, "8 5", "2 4", "10 4 2 4"][i];

export function numberText(n: number) {
	if (!Number.isFinite(n)) return "—";
	return String(Number(n.toPrecision(5)));
}

// Count by integer multiples, rather than accumulating fractional steps.
export function ticks(range: Range, count: number) {
	const raw = (range[1] - range[0]) / count;
	const unit = 10 ** Math.floor(Math.log10(raw));
	const step = ([1, 2, 5].find(n => n * unit >= raw) ?? 10) * unit;
	const start = Math.ceil(range[0] / step - 1e-10);
	const result: number[] = [];
	for (let i = 0; i <= count; i++) {
		const value = (start + i) * step;
		if (!Number.isFinite(value) || value > range[1] + step * 1e-10) break;
		result.push(value);
	}
	return result;
}

export function useFrame(y: Range) {
	const ref = useRef<HTMLDivElement>(null);
	const [width, setWidth] = useState(600);
	useEffect(() => {
		if (!ref.current || typeof ResizeObserver === "undefined") return;
		const observer = new ResizeObserver(([entry]) => {
			if (entry?.contentRect.width) setWidth(Math.max(280, Math.round(entry.contentRect.width)));
		});
		observer.observe(ref.current);
		return () => observer.disconnect();
	}, []);
	const height = Math.round(Math.max(226, width * 0.48));
	const yt = ticks(y, 5);
	const left = Math.max(34, ...yt.map(n => numberText(n).length * 8 + 12));
	const right = width - 26, top = 14, bottom = height - 31;
	const px = (t: number) => left + t * (right - left);
	const py = (v: number) => bottom - fraction(y, v) * (bottom - top);
	return { ref, width, height, left, right, top, bottom, yt, px, py };
}
type Frame = ReturnType<typeof useFrame>;

type Probe = {
	steps: number;
	position: (index: number) => number;
	indexAt: (fraction: number) => number;
	read: (index: number) => { heading: string; values: number[]; point?: string };
};

function Readout({ frame, probe, names, title }: { frame: Frame; probe: Probe; names: string[]; title: string }) {
	const [index, setIndex] = useState<number | null>(null);
	const current = Math.min(index ?? 0, probe.steps);
	const { heading, values, point } = probe.read(current);
	const rows = names.map((name, i) => `${name} = ${numberText(values[i]!)}`);
	const x = probe.position(current);
	function move(e: PointerEvent<HTMLDivElement>) {
		const rect = e.currentTarget.getBoundingClientRect();
		const local = (e.clientX - rect.left) / rect.width * frame.width;
		const t = (local - frame.left) / (frame.right - frame.left);
		setIndex(Math.max(0, Math.min(probe.steps, probe.indexAt(t))));
	}
	return (
		<div role="slider" tabIndex={0} aria-label={`Explore ${title}`}
			aria-valuemin={0} aria-valuemax={probe.steps} aria-valuenow={current}
			aria-valuetext={[heading, ...rows, point].filter(Boolean).join(", ")}
			className="absolute inset-0 cursor-crosshair touch-pan-y rounded-sm focus-visible:ring-1 focus-visible:ring-foreground"
			onFocus={() => setIndex(i => i ?? 0)} onBlur={() => setIndex(null)}
			onPointerDown={move} onPointerMove={move}
			onPointerLeave={e => { if (e.pointerType === "mouse") setIndex(null); }}
			onPointerCancel={() => setIndex(null)}
			onKeyDown={e => {
				switch (e.key) {
					case "ArrowRight": case "ArrowUp": setIndex(Math.min(probe.steps, current + 1)); break;
					case "ArrowLeft": case "ArrowDown": setIndex(Math.max(0, current - 1)); break;
					case "Home": setIndex(0); break;
					case "End": setIndex(probe.steps); break;
					case "Escape": setIndex(null); break;
					default: return;
				}
				e.preventDefault();
			}}
		>
			{index !== null && <div aria-hidden="true" className="pointer-events-none">
				<div className="absolute border-l border-dashed border-muted-foreground" style={{
					left: `${100 * x / frame.width}%`, top: frame.top, bottom: frame.height - frame.bottom,
				}} />
				<div className="absolute top-2 max-w-[48%] rounded-md border bg-card px-2.5 py-2 text-xs leading-relaxed wrap-anywhere shadow-sm"
					style={x < frame.width / 2 ? { right: 4 } : { left: 4 }}>
					<div className="font-semibold">{heading}</div>
					{rows.map((row, i) => <div key={i}>{row}</div>)}
					{point && <div className="text-muted-foreground">{point}</div>}
				</div>
			</div>}
		</div>
	);
}

type FrameProps = {
	frame: Frame; title: string; description: string; names: string[];
	labels: { x: number; text: string }[]; yLabel?: string; bars?: boolean;
	probe?: Probe; children: ReactNode; annotations?: ReactNode;
};

export function FigureFrame({ frame, title, description, names, labels, yLabel, bars, probe, children, annotations }: FrameProps) {
	const { ref, width, height, left, right, top, bottom, yt, py } = frame;
	const clip = useId();
	return (
		<div ref={ref} className="mx-auto w-full max-w-[42em] text-foreground">
			<div className="pr-8 font-semibold tracking-tight wrap-anywhere">{title}</div>
			{yLabel && <div className="text-sm text-muted-foreground wrap-anywhere">{yLabel}</div>}
			<div className="relative my-1">
				<svg role="img" aria-label={description} width="100%" viewBox={`0 0 ${width} ${height}`} style={{ display: "block" }}>
					<defs><clipPath id={clip}><rect x={left} y={top} width={right - left} height={bottom - top} /></clipPath></defs>
					<g fill={muted} fontFamily="var(--font-mono)" fontSize={10.5}>
						{yt.map(n => <g key={n}>
							<line x1={left} x2={right} y1={py(n)} y2={py(n)} stroke={n === 0 ? muted : "var(--border)"} />
							<text x={left - 9} y={py(n)} dy=".35em" textAnchor="end">{numberText(n)}</text>
						</g>)}
						{labels.map(({ x, text }, i) => <g key={i}>
							{bars === undefined && <line x1={x} x2={x} y1={top} y2={bottom} stroke={text === "0" ? muted : "var(--border)"} />}
							<text x={Math.max(text.length * 4, Math.min(width - text.length * 4, x))} y={bottom + 19} textAnchor="middle">{text}</text>
						</g>)}
					</g>
					<g clipPath={`url(#${clip})`}>{children}</g>
					{annotations}
				</svg>
				{probe && <Readout frame={frame} probe={probe} names={names} title={title} />}
			</div>
			<div className="flex flex-wrap justify-center gap-x-5 gap-y-1 text-sm leading-snug" data-figure-legend="">
				{names.map((name, i) => <span key={i} className="inline-flex min-w-0 items-center gap-2 wrap-anywhere">
					<svg aria-hidden="true" width={bars ? 12 : 30} height="12" className="shrink-0">
						{bars ? <rect width="12" height="12" fill={tone(i)} /> :
							<path d="M0 6H30" stroke={tone(i)} strokeWidth={2.25} strokeDasharray={dash(i)} />}
					</svg>{name}
				</span>)}
			</div>
		</div>
	);
}
