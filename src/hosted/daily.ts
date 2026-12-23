import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { directory } from "./db.ts";
import { checkVolume, expire, sweepTemporary } from "./maintenance.ts";
import { ensurePolicy } from "./policy.ts";

const hour = 3_600_000;
const stockholmHour = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Stockholm", hour: "2-digit", hourCycle: "h23" });

// Stockholm 03:30 always falls on the same UTC date, after either DST
// transition. At 03:30 UTC the offset is already the one we need.
export function nextMaintenance(after: number) {
	const day = new Date(after);
	day.setUTCHours(3, 30, 0, 0);
	const due = () => day.getTime() - (Number(stockholmHour.format(day)) - 3) * hour;
	const today = due();
	if (today > after) return today;
	day.setUTCDate(day.getUTCDate() + 1);
	return due();
}

function readDue(file: string) {
	try {
		const last = Number(readFileSync(file, "utf8"));
		if (Number.isSafeInteger(last) && last > 0 && last <= Date.now()) return nextMaintenance(last);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.warn("Hosted maintenance record unavailable");
	}
	return 0;
}

// Start after the boot policy fetch. Only the server owns this scheduler.
export function startMaintenance() {
	const file = join(directory("."), "maintenance.last");
	let due = readDue(file);
	let timer: NodeJS.Timeout | undefined;
	let stopped = false;
	let running = false;

	function run() {
		let volumeChecked = false;
		try { checkVolume(); volumeChecked = true; }
		catch { console.warn("Hosted volume check failed"); }
		try {
			sweepTemporary();
			if (expire() === undefined || !volumeChecked) return;
			const completed = Date.now();
			writeFileSync(file + ".new", String(completed), { mode: 0o600 });
			renameSync(file + ".new", file);
			due = nextMaintenance(completed);
		} catch { console.warn("Hosted maintenance failed"); }
	}

	function arm() {
		// Monotonic timeouts pause during suspend. Recheck wall time at least
		// hourly, also leaving failed runs due for the next incoming request.
		const remaining = due - Date.now();
		timer = setTimeout(() => {
			if (Date.now() >= due) check();
			else arm();
		}, remaining > 0 ? Math.min(hour, remaining) : hour).unref();
	}

	function check() {
		if (stopped || running || Date.now() < due) return;
		running = true;
		clearTimeout(timer);
		setImmediate(async () => {
			if (stopped) return;
			await ensurePolicy();
			if (stopped) return;
			run();
			running = false;
			arm();
		});
	}

	if (Date.now() >= due) run();
	arm();
	return { check, stop() { stopped = true; clearTimeout(timer); } };
}
