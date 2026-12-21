import type { ServerEvents } from "@/src/core";

export function SafetyNotice({ action }: Pick<ServerEvents["hosted-notice"], "action">) {
	if (action === "support_card") return (
		<aside role="status" className="space-y-2 rounded-xl border bg-card p-4 text-sm text-card-foreground">
			<p className="font-medium">You don’t have to handle this alone.</p>
			<p>You can talk to <a className="underline" href="https://www.uu.se/en/students/support-and-services/in-a-crisis-or-ill" target="_blank" rel="noreferrer">UU’s Student Health Service (Studenthälsan)</a> or call Självmordslinjen at <a className="underline" href="tel:90101?oai_link_source=model_response_hotline">90101</a>.</p>
			<p>If you or someone else is in immediate danger, call <a className="underline" href="tel:112">112</a>.</p>
		</aside>
	);
	return <p role="status" className="text-sm text-muted-foreground">
		{action === "remind_terms" ? "Please share only material you have permission to use." : "Please slow down and wait a minute before sending another message."}
	</p>;
}
