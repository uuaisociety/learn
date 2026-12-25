import { MAX_MATERIAL_FILES } from "@/lib/hosted-materials";

export interface Picked { file: File; name: string }
export interface Choice { files: Picked[]; leftOut: { name: string; why: string }[] }

const MAX_FILE = 25 * 1024 * 1024;
const MAX_ZIP = 250 * 1024 * 1024;
const readable = /\.(?:pdf|txt|md|markdown|png|jpe?g|webp|gif)$/i;
const office = /\.(?:docx?|pptx?|odt|odp|key|pages|rtf)$/i;
const photo = /\.(?:heic|heif|tiff?)$/i;
export const ACCEPTED_MATERIALS = ".pdf,.txt,.md,.markdown,.png,.jpg,.jpeg,.webp,.gif,.zip,image/png,image/jpeg,image/webp,image/gif";

function problem(name: string, size: number) {
	if (office.test(name)) return "Save it as a PDF first";
	if (photo.test(name)) return "Save it as a JPEG or PDF first";
	if (!readable.test(name)) return "This type of file can't be read";
	if (!size) return "The file is empty";
	if (size > MAX_FILE) return "Larger than 25 MB";
}

/** A downloaded folder arrives as a .zip. It is opened here in the browser and
 * its files are added one by one, so the server never has to unpack anything. */
async function unpack(zip: File, choice: Choice, used: { bytes: number; files: number }) {
	if (zip.size > MAX_ZIP) return void choice.leftOut.push({ name: zip.name, why: "Larger than 250 MB" });
	const { unzipSync } = await import("fflate");
	let seen = 0;
	const before = choice.files.length + choice.leftOut.length;
	try {
		const entries = unzipSync(new Uint8Array(await zip.arrayBuffer()), {
			filter({ name, originalSize }) {
				const base = name.split("/").at(-1)!;
				if (!base || base.startsWith(".") || name.startsWith("__MACOSX/")) return false;
				if (++seen > 2000) return false; // a list nobody can read
				const why = problem(base, originalSize) ?? (used.files >= MAX_MATERIAL_FILES || used.bytes + originalSize > MAX_ZIP ? "Too many files in the .zip" : undefined);
				if (why) choice.leftOut.push({ name: base, why });
				else { used.files++; used.bytes += originalSize; }
				return !why;
			},
		});
		for (const [path, bytes] of Object.entries(entries)) {
			const name = path.split("/").at(-1)!;
			choice.files.push({ name, file: new File([bytes as Uint8Array<ArrayBuffer>], name) });
		}
		if (seen > 2000) choice.leftOut.push({ name: zip.name, why: "Only the first 2,000 files in a .zip are looked at" });
		if (choice.files.length + choice.leftOut.length === before) choice.leftOut.push({ name: zip.name, why: "The .zip is empty" });
	} catch { choice.leftOut.push({ name: zip.name, why: "This .zip is damaged or locked with a password" }); }
}

/** Sort a selection into what can be added and what can't, with the reason. */
export async function choose(selected: Iterable<File>, existing: readonly string[] = []): Promise<Choice> {
	const choice: Choice = { files: [], leftOut: [] };
	const used = { bytes: 0, files: 0 }; // one limit for all the .zip files together
	for (const file of selected) {
		if (/\.zip$/i.test(file.name)) { await unpack(file, choice, used); continue; }
		// A photo pasted or dropped from a phone can have a type but no ending.
		const why = problem(readable.test(file.name) || !file.type.startsWith("image/") ? file.name : file.name + "." + file.type.slice(6), file.size);
		if (why) choice.leftOut.push({ name: file.name, why });
		else choice.files.push({ file, name: file.name });
	}
	const known = new Set(existing);
	choice.files = choice.files.filter(({ name }) => {
		if (!known.has(name)) { known.add(name); return true; }
		choice.leftOut.push({ name, why: "A file with this name is already here" });
		return false;
	});
	const room = Math.max(0, MAX_MATERIAL_FILES - existing.length);
	for (const { name } of choice.files.splice(room)) choice.leftOut.push({ name, why: `A course can have ${MAX_MATERIAL_FILES} files` });
	return choice;
}
