import { UUAIS_PATH, UUAIS_VIEW_BOX } from "@/lib/uuais-mark";

/**
 * The UU AI Society mark (the uuais.com triangle, traced from its logo) with
 * the product name beside it. Hosted builds show it where upstream shows the
 * LearnHarness mark (components/lh-mark.tsx). The mark keeps Society Red in
 * every theme; the name follows the text color.
 */
export function UuaisMark({ className = "" }: { className?: string }) {
	return (
		<span className="uuais-mark" data-uuais-mark="">
			<svg viewBox={UUAIS_VIEW_BOX} className={className} aria-hidden="true" focusable="false">
				<path
					fillRule="evenodd"
					d={UUAIS_PATH}
				/>
			</svg>
			<span className="uuais-mark-name">UUAIS</span>
		</span>
	);
}
