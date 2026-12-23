import type { UserSettings } from "../core/settings.ts";
import { access, read, write } from "./db.ts";
import { preferences } from "./policy.ts";

const idle = 15 * 60_000;
interface Sitting {
	startedAt: number;
	lastActivityAt: number;
	lastClaimAt?: number;
}
interface StoredSettings extends UserSettings { sitting?: Sitting }

function current(sitting: Sitting, now: number) {
	return now - sitting.lastActivityAt < idle && now >= sitting.lastActivityAt;
}
function claimed(sitting: Sitting) {
	return sitting.lastClaimAt !== undefined && sitting.lastClaimAt >= sitting.startedAt;
}

export function sittingClaimed() {
	const sitting = read<StoredSettings>("settings", "0")?.sitting;
	return !!sitting && current(sitting, Date.now()) && claimed(sitting);
}

// Called only for student actions. Polls and background work must not keep
// a sitting alive. A prompt claim shares the caller's SQLite transaction.
export function studyActivity(claim = false) {
	return access(() => {
		const settings = read<StoredSettings>("settings", "0") ?? { version: 1 };
		const now = Date.now();
		const previous = settings.sitting;
		const sitting: Sitting = {
			startedAt: previous && current(previous, now) ? previous.startedAt : now,
			lastActivityAt: now, lastClaimAt: previous?.lastClaimAt,
		};
		const granted = claim && !claimed(sitting);
		if (granted) sitting.lastClaimAt = now;
		write("settings", "0", { ...settings, sitting });
		return granted;
	});
}

// UI preference saves must not reset the private sitting clock.
export function savePreferences(settings: UserSettings) {
	access(() => {
		const sitting = read<StoredSettings>("settings", "0")?.sitting;
		write("settings", "0", { ...preferences(settings), sitting });
	});
}
