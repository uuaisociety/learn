/** A small arithmetic grammar. Only the closures built here ever execute. */
export type Curve = (x: number) => number;
export type Result<T> = { value: T } | { error: string };

const functions = new Map<string, Curve>([
	["sin", Math.sin], ["cos", Math.cos], ["tan", Math.tan], ["exp", Math.exp],
	["log", Math.log], ["ln", Math.log], ["sqrt", Math.sqrt], ["abs", Math.abs],
]);

export function parseExpression(source: string): Result<Curve> {
	// Bound both recursion and the work per sample, even for malformed input.
	if (source.length > 512) return { error: "The expression is too long." };
	const tokens = source.match(/(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?|[a-zA-Z]+|\S/g) ?? [];
	let pos = 0;
	const peek = () => tokens[pos] ?? "";
	function take(token: string) {
		if (peek() !== token) return false;
		pos++;
		return true;
	}
	function group(): Curve {
		if (!take("(")) throw Error("Expected an opening parenthesis.");
		const inside = sum();
		if (!take(")")) throw Error("Expected a closing parenthesis.");
		return inside;
	}
	function atom(): Curve {
		if (peek() === "(") return group();
		const name = tokens[pos++];
		if (!name) throw Error("Expected a number or x.");
		if (name === "x") return x => x;
		if (name === "pi") return () => Math.PI;
		if (name === "e") return () => Math.E;
		const fn = functions.get(name);
		if (fn) {
			const arg = group();
			return x => fn(arg(x));
		}
		const n = Number(name);
		if (!Number.isFinite(n)) throw Error(`Unexpected token “${name}”.`);
		return () => n;
	}
	// The exponent is itself signed, so -x^2 = -(x^2) and 2^-3^2 = 2^-(3^2).
	function signed(): Curve {
		if (take("+")) return signed();
		if (take("-")) {
			const arg = signed();
			return x => -arg(x);
		}
		const base = atom();
		if (!take("^")) return base;
		const power = signed();
		return x => base(x) ** power(x);
	}
	function product(): Curve {
		let result = signed();
		while (peek() === "*" || peek() === "/" || /^[a-z(]/.test(peek())) {
			const divide = take("/");
			if (!divide) take("*"); // also accept 2x, 2(x+1) and (x+1)(x-1)
			const left = result, right = signed();
			result = divide ? x => left(x) / right(x) : x => left(x) * right(x);
		}
		return result;
	}
	function sum(): Curve {
		let result = product();
		while (peek() === "+" || peek() === "-") {
			const plus = tokens[pos++] === "+";
			const left = result, right = product();
			result = plus ? x => left(x) + right(x) : x => left(x) - right(x);
		}
		return result;
	}
	try {
		const value = sum();
		return peek() ? { error: `Unexpected token “${peek()}”.` } : { value };
	} catch (error) {
		return { error: error instanceof Error ? error.message : "Invalid expression." };
	}
}
