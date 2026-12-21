import { UUAIS_PATH, UUAIS_VIEW_BOX } from "@/lib/uuais-mark";

/** The hosted wordmark uses the theme’s mark colour and the surrounding text colour. */
export function UuaisMark({ className = "" }: { className?: string }) {
	return (
		<span className="uuais-mark" data-uuais-mark="">
			<svg viewBox={UUAIS_VIEW_BOX} className={className} aria-hidden="true" focusable="false">
				<path fill="currentColor" fillRule="evenodd" d={UUAIS_PATH} />
			</svg>
			<span className="uuais-mark-name">UUAIS</span>
		</span>
	);
}
