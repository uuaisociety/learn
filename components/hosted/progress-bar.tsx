/** Without a share it moves, to show that something is happening. The words next to it carry the news. */
export function ProgressBar({ share }: { share?: number }) {
	return <div className="uuais-bar" data-moving={share === undefined || undefined} aria-hidden="true"><i style={share === undefined ? undefined : { width: `${Math.round(100 * share)}%` }} /></div>;
}
