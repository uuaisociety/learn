import type { PDFPageProxy } from "pdfjs-dist/legacy/build/pdf.mjs";

type Matrix = readonly number[];
const times = (m: Matrix, n: Matrix): Matrix => [
	m[0]! * n[0]! + m[2]! * n[1]!, m[1]! * n[0]! + m[3]! * n[1]!,
	m[0]! * n[2]! + m[2]! * n[3]!, m[1]! * n[2]! + m[3]! * n[3]!,
	m[0]! * n[4]! + m[2]! * n[5]! + m[4]!, m[1]! * n[4]! + m[3]! * n[5]! + m[5]!,
];
/** Width and height on the page, in points, of a box given in local coordinates. */
function size(m: Matrix, [x0, y0, x1, y1]: ArrayLike<number> & Iterable<number>) {
	const w = x1! - x0!, h = y1! - y0!;
	return [Math.abs(m[0]! * w) + Math.abs(m[2]! * h), Math.abs(m[1]! * w) + Math.abs(m[3]! * h)] as const;
}

/** pdfjs path data: move 0, line 1, curve 2, quadratic 3, close 4, each followed by its points.
 * Straight rules and boxes only run along the axes; drawings curve or slant. */
function slanted(data: ArrayLike<number>) {
	let x = 0, y = 0;
	for (let i = 0; i < data.length;) {
		const op = data[i++];
		if (op === 2 || op === 3) return true;
		if (op === 4) continue;
		if (op !== 0 && op !== 1) return false; // An unknown encoding must not run away.
		const nx = data[i++]!, ny = data[i++]!;
		if (op === 1 && Math.abs(nx - x) > 1e-3 && Math.abs(ny - y) > 1e-3) return true;
		x = nx;
		y = ny;
	}
	return false;
}

/**
 * Whether a page draws something a reader would call a figure. Mathematical text is full of painted
 * rules (fraction bars, underlines, tables, frames), so those alone never count: it takes a picture,
 * a curve or slanted line of some size, or several boxes as in a bar chart or block diagram.
 */
export async function drawsFigure(page: PDFPageProxy, signal?: AbortSignal, minimum = 12): Promise<boolean> {
	const { OPS } = await import("pdfjs-dist/legacy/build/pdf.mjs");
	const images = new Set<number>([
		OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintInlineImageXObjectGroup, OPS.paintImageMaskXObject,
		OPS.paintImageMaskXObjectGroup, OPS.paintImageMaskXObjectRepeat, OPS.paintImageXObjectRepeat,
	]);
	const { fnArray, argsArray } = await page.getOperatorList();
	signal?.throwIfAborted();
	let m: Matrix = [1, 0, 0, 1, 0, 0];
	const stack: Matrix[] = [];
	let boxes = 0;
	for (let i = 0; i < fnArray.length; i++) {
		const op = fnArray[i]!, args = argsArray[i];
		if (op === OPS.save) stack.push(m);
		else if (op === OPS.restore) m = stack.pop() ?? m;
		else if (op === OPS.transform) m = times(m, args);
		else if (op === OPS.paintFormXObjectBegin) {
			stack.push(m);
			if (args?.[0]) m = times(m, args[0]);
		} else if (op === OPS.paintFormXObjectEnd) m = stack.pop() ?? m;
		else if (op === OPS.shadingFill) return true;
		else if (images.has(op)) {
			// Grouped and repeated images carry their own transforms; a single one fills the unit square.
			const single = op === OPS.paintImageXObject || op === OPS.paintInlineImageXObject || op === OPS.paintImageMaskXObject;
			const [w, h] = size(m, [0, 0, 1, 1]);
			if (!single || (w >= minimum && h >= minimum)) return true;
		} else if (op === OPS.constructPath && args[0] !== OPS.endPath && args[2]) {
			const [w, h] = size(m, args[2]);
			if (w < minimum || h < minimum) continue;
			if (args[1]?.[0] && slanted(args[1][0])) return true;
			if (++boxes >= 4) return true;
		}
	}
	return false;
}
