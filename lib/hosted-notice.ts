/** Private SSE payload for the hosted tutor and student UI. */
export type HostedNotice = {
	chatId: string;
	messageId: string;
	action: "support_card" | "remind_terms" | "rate_limit";
};
