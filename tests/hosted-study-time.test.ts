import assert from "node:assert/strict";
import { test } from "node:test";
import { studyTime } from "../components/hosted/study-time.ts";

test("English study times use local calendar days and 24-hour time across month and year boundaries", () => {
	const now = new Date(2026, 11, 22, 14);
	const format = (year: number, day: number, hour = 19, minute = 5) => studyTime(new Date(year, 11, day, hour, minute).toISOString(), now);
	assert.equal(format(2026, 22, 13, 25), "today at 13:25");
	assert.equal(format(2026, 22, 0, 3), "today at 00:03");
	assert.equal(format(2026, 21, 22, 40), "yesterday at 22:40");
	assert.equal(format(2026, 16), "Wednesday at 19:05");
	assert.equal(format(2026, 15), "15 Dec");
	assert.equal(format(2026, 12), "12 Dec");
	assert.equal(format(2025, 12), "12 Dec 2025");
	assert.equal(studyTime(new Date(2025, 11, 31, 23, 58).toISOString(), new Date(2026, 0, 1, 0, 1)), "yesterday at 23:58");
	assert.equal(studyTime(new Date(2026, 2, 29, 0, 5).toISOString(), new Date(2026, 2, 30, 0, 1)), "yesterday at 00:05");
	assert.equal(studyTime(new Date(2026, 9, 25, 0, 5).toISOString(), new Date(2026, 9, 26, 23, 45)), "yesterday at 00:05");
});
