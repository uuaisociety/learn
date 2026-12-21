/**
 * The UU AI Society mark (the uuais.com triangle, traced from its logo) with
 * the product name beside it. Hosted builds show it where upstream shows the
 * LearnHarness mark (components/lh-mark.tsx). The mark keeps Society Red in
 * every theme; the name follows the text color.
 */
export function UuaisMark({ className = "" }: { className?: string }) {
	return (
		<span className="uuais-mark" data-uuais-mark="">
			<svg viewBox="192 250 640 610" className={className} aria-hidden="true" focusable="false">
				<path
					fillRule="evenodd"
					d="M256 286H770Q806 286 816 314Q822 334 808 360L562 790Q542 828 510 836Q486 840 474 826Q462 812 448 786L208 358Q196 336 204 314Q216 286 256 286ZM376 379L556 693L738 379Z"
				/>
			</svg>
			<span className="uuais-mark-name">UUAIS</span>
		</span>
	);
}
