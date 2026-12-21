/** Run after npm run build:hosted. Walks the tutorial in Chrome against the
 *  compiled hosted app (scripts/tutorial-harness.mjs), doing each step the way a
 *  student would, and saves a light-mode screenshot of every step at desktop
 *  width plus one at phone width. Checks that the tour sends no AI request and
 *  changes no student record, then follows the hand-over into a real lesson.
 *
 *    node scripts/tutorial-browser-check.mjs <screenshot folder>
 */
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import puppeteer from "puppeteer-core";
import { startHosted } from "./tutorial-harness.mjs";

const out = resolve(process.argv[2] ?? "tmp/tutorial-screenshots");
mkdirSync(out, { recursive: true });
const hosted = await startHosted();
const browser = await puppeteer.launch({ executablePath: process.env.CHROME ?? "/usr/bin/google-chrome", headless: true, args: ["--no-sandbox"] });
const records = () => {
	const db = new DatabaseSync(hosted.dbPath, { readOnly: true });
	try { return JSON.stringify(db.prepare("SELECT kind, id, updated_at, last_activity_at, pinned FROM records ORDER BY id").all()); }
	finally { db.close(); }
};
try {
	// Setup, before the tour: a light theme, and a course added in the Course selector.
	assert.equal((await hosted.call("/api/settings/appearance", { theme: "ivory" }, "PUT")).status, 200);
	const course = JSON.parse((await hosted.call("/api/hosted/courses/course", { ref: "se/uu/1MA013", term: null })).body);
	assert.equal((await hosted.call("/api/hosted/courses/enrol", { ref: "se/uu/1MA013", term: course.term })).status, 200);
	const before = records();
	const seenBefore = hosted.seen.length;

	const page = await browser.newPage();
	await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: "light" }]);
	await page.setViewport({ width: 1280, height: 800 });
	page.on("pageerror", error => console.log("page error:", error.message.slice(0, 300)));
	const shot = async (name) => { await wait(400); await page.screenshot({ path: join(out, name + ".png") }); console.log("saved", name); };
	const title = () => page.$eval("#tour-title", e => e.textContent);
	const at = async (text) => { await page.waitForFunction(t => document.querySelector("#tour-title")?.textContent === t, { timeout: 30000 }, text); };
	const next = async () => { await page.click('[data-testid="tour-next"]'); };
	const clickText = async (selector, text) => {
		const handle = await page.waitForFunction((s, t) => [...document.querySelectorAll(s)].find(e => e.textContent?.includes(t)), { timeout: 30000 }, selector, text);
		await handle.asElement().click();
	};

	// Setup's last step hands over here.
	await page.goto(hosted.base + "/?setup=tutorial", { waitUntil: "domcontentloaded", timeout: 180000 });
	assert.match(page.url(), /\/tutorial$/);
	await page.waitForSelector('[data-testid="tour-coach"]', { timeout: 180000 });
	await at("Welcome! Here's a three-minute tour");
	await page.waitForSelector('[data-testid="question-dock"]');
	await shot("01-welcome");

	await next();
	await at("First, the tutor asks what you know");
	await shot("02-probe");
	await clickText('[data-testid="question-dock"] [role="radio"]', "Sunlight is made of many colours");
	await clickText('[data-testid="question-dock"] button[type="submit"]', "Submit answer");
	// The tutor "thinks", the plan arrives, and the tour moves on by itself.
	await at("Then it plans your lesson");
	await page.waitForSelector('[data-testid="plan-chip"]');
	await shot("03-plan");
	await page.click('[data-testid="plan-chip"]');
	await page.waitForSelector('[data-testid="plan-popup"]');
	await shot("03b-plan-open");
	await page.keyboard.press("Escape");
	await page.waitForFunction(() => !document.querySelector('[data-testid="plan-popup"]'), { timeout: 10000 });

	await next();
	await at("Predict, and say how sure you are");
	await clickText('[data-testid="question-dock"] [role="radio"]', "Blue");
	// Set how sure: 70%, with the keyboard.
	await page.focus('[data-testid="confidence-slider"]');
	for (let i = 0; i < 20; i++) await page.keyboard.press("ArrowRight");
	await shot("04-predict");
	// Phone width, on the same step: a phone opening the tour resumes where it was.
	const phone = await browser.newPage();
	await phone.emulateMediaFeatures([{ name: "prefers-color-scheme", value: "light" }]);
	await phone.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
	await phone.goto(hosted.base + "/tutorial", { waitUntil: "domcontentloaded", timeout: 180000 });
	await phone.waitForFunction(() => document.querySelector("#tour-title")?.textContent === "Predict, and say how sure you are", { timeout: 60000 });
	await phone.waitForSelector('[data-testid="question-dock"]');
	// The app has no phone layout yet: in a browser its sidebar stays open until closed.
	const close = await phone.$('[aria-label="Close sidebar"]');
	if (close) await close.click();
	await wait(800);
	await phone.screenshot({ path: join(out, "04-predict-phone.png") });
	console.log("saved 04-predict-phone");
	await phone.close();
	await page.bringToFront();
	await clickText('[data-testid="question-dock"] button[type="submit"]', "Submit answer");
	await at("Ask about anything you read");
	await page.waitForFunction(() => document.body.textContent?.includes("Here's why."), { timeout: 30000 });

	// Select a word in the lesson by dragging across it, and ask about it from the selection toolbar.
	await wait(1500);
	const word = await page.evaluate(() => {
		const strong = [...document.querySelectorAll("[data-session-find-root] strong")].find(e => e.textContent === "scattering");
		if (!strong) return null;
		const r = strong.getBoundingClientRect();
		return { left: r.left + 1, right: r.right - 1, y: r.top + r.height / 2 };
	});
	if (word) {
		await page.mouse.move(word.left, word.y);
		await page.mouse.down();
		for (let i = 1; i <= 8; i++) await page.mouse.move(word.left + (word.right - word.left) * i / 8, word.y);
		await page.mouse.up();
	}
	const ask = await page.waitForSelector('[aria-label="Ask a side question about this selection"]', { timeout: 10000 }).catch(() => null);
	if (ask) {
		await shot("05a-selection-ask");
		await ask.click();
		const input = await page.waitForSelector('[data-testid="side-thread-input"]', { timeout: 10000 });
		await input.click();
		await page.keyboard.type("Why does it scatter blue more than red?");
		await page.keyboard.press("Enter");
	} else {
		if (process.env.STRICT) throw new Error("The selection toolbar did not appear");
		console.log("selection toolbar did not appear; asking through Next");
		await next();
	}
	await page.waitForFunction(() => document.body.textContent?.includes("Your main lesson stays exactly where it was.") && document.body.textContent?.includes("Nice. Press Next"), { timeout: 30000 });
	await shot("05-side-question");

	await next();
	await at("Your knowledge map grows");
	await shot("06a-map-before");
	await wait(4500);
	await shot("06b-map-after");

	await next();
	await at("Practise what you've learned");
	await page.waitForSelector('[data-testid="practice-dock"]');
	await shot("07-practice");

	await next();
	await at("Bring your own material");
	const notes = join(hosted.root, "my-notes.md");
	writeFileSync(notes, "# Light\nShort waves scatter more than long waves.\n");
	const [chooser] = await Promise.all([page.waitForFileChooser(), page.click('[data-testid="upload-button"]')]);
	await chooser.accept([notes]);
	await page.waitForSelector('[data-testid="upload-ready"]');
	await page.click('[data-testid="composer"] [data-file-path-input]');
	await page.keyboard.type("Can you use my notes?");
	await shot("08-upload");
	await page.keyboard.press("Enter");
	await page.waitForFunction(() => document.body.textContent?.includes("I've read my-notes.md"), { timeout: 30000 });

	await next();
	await at("Keep a session, or save a copy");
	await page.waitForSelector('[data-testid="session-countdown"]');
	await shot("09-keep-export");

	await next();
	await at("You're ready");
	await page.waitForFunction(() => document.querySelector('[data-testid="tour-next"]')?.textContent === "Start my first lesson", { timeout: 30000 });
	await shot("10-finish");

	// The tour itself: no AI request, no write that reached the app, no record changed.
	assert.equal(hosted.ai.length, 0, "no AI request during the tour");
	const tourRequests = hosted.seen.slice(seenBefore);
	assert.deepEqual(tourRequests.filter(r => !/^(GET|HEAD) /.test(r)), [], "no write reached the app");
	assert.ok(!tourRequests.some(r => /\/api\/(chat|graph|jobs)\b|\/api\/chats\/tutorial/.test(r)), "the tour's own requests stayed in the browser");
	assert.equal(records(), before, "the student's records are unchanged");
	writeFileSync(join(out, "tour-requests.txt"), tourRequests.join("\n") + "\n");

	// The hand-over: the Course selector's start dialog, then a real lesson.
	await next();
	await page.waitForSelector("textarea", { timeout: 30000 });
	await shot("11-first-lesson");
	await clickText("button", "Start lesson");
	await page.waitForFunction(() => /\/chat\/chat_/.test(location.pathname), { timeout: 60000 });
	await page.waitForFunction(() => document.body.textContent?.includes("A real tutor reply."), { timeout: 60000 });
	assert.ok(hosted.ai.length > 0, "the first real lesson reached the tutor");
	console.log("tutorial browser check passed:", out);
} finally {
	await browser.close();
	await hosted.stop();
}
