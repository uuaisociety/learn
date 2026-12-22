/** Compare local calendar days, including 23- and 25-hour days at DST changes. */
function calendarDay(date: Date) {
	return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86_400_000;
}

export function studyTime(updatedAt: string, now: Date) {
	const date = new Date(updatedAt);
	if (!Number.isFinite(date.getTime())) return "";
	const days = calendarDay(now) - calendarDay(date);
	if (days >= 0 && days <= 6) {
		const day = days === 0 ? "today" : days === 1 ? "yesterday" : date.toLocaleDateString("en-GB", { weekday: "long" });
		return day + " at " + date.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
	}
	return date.toLocaleDateString("en-GB", {
		day: "numeric", month: "short", year: date.getFullYear() === now.getFullYear() ? undefined : "numeric",
	});
}
