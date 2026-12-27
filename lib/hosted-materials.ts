/** Course materials, shared by src/hosted/materials*.ts and the browser. */
export const MATERIAL_TYPES = ["exam", "solutions", "problems", "notes", "formulas", "other"] as const;
export type MaterialType = (typeof MATERIAL_TYPES)[number];
export const isMaterialType = (value: unknown): value is MaterialType => MATERIAL_TYPES.includes(value as MaterialType);

export const TYPE_LABELS: Record<MaterialType, string> = {
	exam: "Old exam", solutions: "Solutions", problems: "Problem sheet", notes: "Lecture notes", formulas: "Formula sheet", other: "Other",
};

export const MAX_MATERIAL_FILES = 100;
export const MAX_NAME = 160;
/** The browser's names for the choices in the tutor's one question about materials. */
export const ADD_FILES_NOW = "Add files now";
export const MATERIALS_LINK = "#materials=";

export interface MaterialScans {
	/** Pages without readable text that we keep as pictures. */
	total: number;
	/** How many of them reading would cover: the first MAX_SCAN_PAGES. */
	readable: number;
	read: number;
	/** Pages we read and found no text on. */
	blank?: number;
	state: "waiting" | "read" | "skipped";
}

export interface MaterialFile {
	id: string;
	name: string;
	type: MaterialType;
	pages: number;
	addedAt: string;
	scans?: MaterialScans;
	/** Pages we could neither read nor keep as pictures. */
	leftOut?: number;
}

export interface MaterialMessage {
	id: string;
	role: "user" | "assistant";
	text: string;
	at: string;
	/** What the assistant opened for this answer, so later answers know. */
	opened?: { name: string; arguments: Record<string, unknown> }[];
	stopped?: true;
	error?: string;
}

export interface ShelfState {
	id: string;
	ref: string;
	code: string;
	title: string;
	permitted: boolean;
	files: MaterialFile[];
	messages: MaterialMessage[];
	/** The answer being written, so a reload can pick it up. */
	answering?: string;
	deletesAt?: string;
}

/** On the course page and in the sidebar. */
export interface ShelfSummary {
	title: string; files: number; summary: string; deletesAt?: string;
	/** Files with pages whose text could not be read. */
	unread?: number;
}

/** What a lesson knows about its course's materials. */
export interface SessionMaterials { ref: string; code: string; title: string; shelf: string | null; files: number; permitted: boolean }

export interface MaterialPageView {
	name: string;
	page: number;
	pages: number;
	text: string;
	/** A data URL of the original page, where we kept one. */
	image?: string;
	scan?: true;
	figure?: true;
	unread?: true;
	leftOut?: true;
}

/** Pages without text the tutor can search: scans not read yet or without legible text, and pages left out. */
export const unreadPages = ({ scans, leftOut = 0 }: Pick<MaterialFile, "scans" | "leftOut">) => leftOut + (scans ? scans.total - scans.read + (scans.blank ?? 0) : 0);

/** A file the tutor can open: it has text, or pictures of its pages. */
export const usable = (file: MaterialFile) => !file.leftOut || file.leftOut < file.pages;

const nouns: Record<MaterialType, [one: string, many: string]> = {
	exam: ["old exam", "old exams"], solutions: ["set of solutions", "sets of solutions"], problems: ["problem sheet", "problem sheets"],
	notes: ["set of lecture notes", "sets of lecture notes"], formulas: ["formula sheet", "formula sheets"], other: ["other file", "other files"],
};
export function materialCounts(files: readonly Pick<MaterialFile, "type">[]) {
	return MATERIAL_TYPES.flatMap(type => {
		const count = files.filter(file => file.type === type).length;
		return count ? [`${count} ${nouns[type][count === 1 ? 0 : 1]}`] : [];
	}).join(", ");
}

const fold = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
// Solutions first: "Lösningar tenta 2023" is not an exam to practise on.
const patterns: [MaterialType, RegExp][] = [
	["solutions", /losning|facit|\bsvar\b|solution|answer.?key|\bsol\b/],
	["formulas", /formel|formula|cheat.?sheet|tabell(?:samling|verk)/],
	["exam", /tenta(?!tiv)|dugga|kontrollskrivning|omprov|\bprov\b|\bexam(?!ple|ensarbet)|midterm|\bfinal\b|\bquiz/],
	["problems", /ovning|uppgift|problem|exercise|assignment|homework|seminari|lektion|lesson|\bpset|worksheet|inlamning|\blabb?\b/],
	["notes", /forelasning|anteckning|lecture|notes|slides|kompendi|chapter|kapitel|sammanfattning|summary/],
];
// Short forms that only mean something in a file name. On a page they are ordinary words.
const inNames: Partial<Record<MaterialType, RegExp>> = {
	solutions: /\blosn|\d ?sol\b|\bsoln?s?\d*\b|\banswers?\b|rattningsmall|marking.?scheme/,
	formulas: /fusklapp|lathund|reference.?sheet/,
	exam: /exam(?!ple|ensarbet)|tentor|\bskrivning|delprov|past.?paper|\bks ?\d/,
	problems: /tutorial|recitation|laboration|arbetsblad|instuderingsfragor|\bquestions\b|\bhw ?\d|\bpset/,
	notes: /handout|overhead|presentation|\bbilder\b|\bforel|\blect? ?\d|^f ?\d{1,2}\b/,
};
/** What the file name says, if anything. */
export function nameType(name: string): MaterialType | undefined {
	const title = fold(name).replace(/\.[a-z]+$/, "").replace(/[_-]+/g, " ");
	return patterns.find(([type, pattern]) => pattern.test(title) || inNames[type]?.test(title))?.[0];
}
/** A first guess the student can change: the file name decides, then the top of the first page. */
export function guessType(name: string, firstPage = ""): MaterialType {
	const top = fold(firstPage).slice(0, 600);
	return nameType(name) ?? patterns.find(([, pattern]) => pattern.test(top))?.[0] ?? "other";
}

/** `#material-f3-2` in an answer: file f3, page 2. */
export function materialLink(href: string | null | undefined) {
	const match = /#material-(f\d{1,6})-(\d{1,4})$/.exec(href ?? "");
	return match ? { file: match[1]!, page: Number(match[2]) } : null;
}
