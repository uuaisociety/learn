/** Statements saved without dollar signs still hold formulas: "g_i(x)≤0", "Σ_i λ_i g_i(x)".
 * Find them and mark them as LaTeX, so they are drawn like all other math. */

const SYMBOLS: Record<string, string> = {
	α: "alpha", β: "beta", γ: "gamma", δ: "delta", ε: "varepsilon", ζ: "zeta", η: "eta", θ: "theta", κ: "kappa", λ: "lambda", μ: "mu", µ: "mu", ν: "nu", ξ: "xi",
	π: "pi", ρ: "rho", σ: "sigma", τ: "tau", φ: "varphi", ϕ: "phi", χ: "chi", ψ: "psi", ω: "omega",
	Γ: "Gamma", Δ: "Delta", Θ: "Theta", Λ: "Lambda", Ξ: "Xi", Π: "Pi", Σ: "Sigma", Φ: "Phi", Ψ: "Psi", Ω: "Omega",
	"∑": "sum", "∏": "prod", "∫": "int", "∂": "partial", "∇": "nabla", "∞": "infty", "√": "surd", "≤": "le", "≥": "ge", "≠": "ne", "≈": "approx", "≡": "equiv", "∈": "in", "∉": "notin",
	"⊂": "subset", "⊆": "subseteq", "∪": "cup", "∩": "cap", "→": "to", "⇒": "Rightarrow", "⇔": "iff", "↦": "mapsto", "∀": "forall", "∃": "exists", "·": "cdot", "×": "times", "±": "pm", "‖": "|", "∥": "|",
	"⊤": "top", "⊥": "perp", "−": "-",
};
const LETTER = "[A-Za-zα-ωΑ-Ωµϕ]";
const SCRIPT = "(?:[_^](?:\\{[^{}]*\\}|\\([^()\\s]*\\)|[-+−]?[A-Za-z0-9α-ωΑ-Ωµ*⊤]+))";
/** A name with an index or a power, or a function of something: g_i, x^2, f(x), L(x,λ). Never snake_case words. */
const NAMED = new RegExp(`(?<![\\p{L}\\p{N}_])(?:${LETTER}|[∑∏∫∇∂])(?:'*${SCRIPT}+'*(?:\\([^()]*\\))?|'*\\((?=[^()]*[^()\\s])[^()]{1,24}\\))(?![\\p{L}\\p{N}_])`, "u");
const SIGN = /[=<>≤≥≠≈≡∈∉⊂⊆∪∩→⇒⇔↦∀∃∑∏∫∂∇∞√±‖∥Σ]/u;
/** Only single letters, numbers and signs: nothing that reads as a word. */
const words = (text: string) => /[A-Za-zÅÄÖåäö]{2,}/.test(text.replace(/(?<![A-Za-z])(?:min|max|sup|inf|arg|log|ln|exp|sin|cos|tan|det|dim|ker|lim)(?![A-Za-z])/g, "").replace(/[_^](?:\{[^{}]*\}|[A-Za-z0-9]+)/g, ""));
const balanced = (token: string) => token.split("(").length === token.split(")").length;
const isMath = (token: string) => !words(token) && balanced(token) && (NAMED.test(token) || SIGN.test(token) || /[α-ωΑ-Ωµϕ]/u.test(token));
const joins = (token: string) => /^(?:[-+*/−·×]|\d+(?:\.\d+)?|[A-Za-z]|min|max)$/u.test(token);

function latex(text: string) {
	return text
		.replace(/Σ(?=[_^\s])/gu, "∑")
		.replace(/([_^])\(([^()]*)\)/g, "$1{$2}")
		.replace(/([_^])([-+−]?[A-Za-z0-9]{2,})/g, (_, mark: string, index: string) => `${mark}{${/^[A-Za-z]{2,}$/.test(index) ? `\\text{${index}}` : index}}`)
		.replace(/(?<![A-Za-z\\{])(min|max|sup|inf|arg|log|ln|exp|sin|cos|tan|det|dim|ker|lim)(?![A-Za-z])/g, "\\$1 ")
		.replace(/[%#&]/g, "\\$&")
		.replace(/./gu, char => { const name = SYMBOLS[char]; return !name ? char : /^[a-z]/i.test(name) ? `\\${name} ` : name === "|" ? "\\| " : name; })
		.replace(/ +(?=[_^,)}]|$)/g, "").replace(/ {2,}/g, " ");
}

/** Brackets and punctuation around a formula belong to the sentence. */
const strip = (token: string) => {
	let end = token.length;
	while (end && (/[.,;:!?]/.test(token[end - 1]!) || (token[end - 1] === ")" && token.slice(0, end).split(")").length > token.slice(0, end).split("(").length))) end--;
	let start = 0;
	while (start < end && token[start] === "(" && token.slice(start, end).split("(").length > token.slice(start, end).split(")").length) start++;
	return [token.slice(0, start), token.slice(start, end), token.slice(end)] as const;
};

export function plainMath(text: string): string {
	// Already LaTeX, or code, links and tables: leave the author's marks alone.
	if (/[$\\`|]|:\/\/|\]\(|(?:^|[^_^])\{/.test(text)) return text;
	const pieces = text.split(/(\s+)/);
	const out: string[] = [];
	for (let i = 0; i < pieces.length;) {
		const [before, first, after] = strip(pieces[i]!);
		// "n > 30" in running text reads well as it is: a formula starts with something to compare.
		const opens = /^(?:min|max|sup|inf)$/.test(first) && !after && isMath(strip(pieces[i + 2] ?? "")[1]);
		if (!opens && (!isMath(first) || /^[=<>≤≥≠≈≡∈∉⊂⊆∪∩→⇒⇔↦±]/u.test(first))) { out.push(pieces[i++]!); continue; }
		// Take the following pieces of the same formula: "f(x) + Σ_i λ_i g_i(x)".
		let run = first, tail = after, next = i + 1;
		for (let at = i + 2; !tail && at < pieces.length; at += 2) {
			const [open, token, rest] = strip(pieces[at]!);
			if (open || !(isMath(token) || joins(token))) break;
			// A lone letter or number only continues a formula after a sign: "x = 3", not "f(x) a".
			if (!isMath(token) && !/^[-+*/−·×]$/u.test(token) && !/[-+*/−·×=<>≤≥≠≈∈→⇒]$/u.test(run)) break;
			run += " " + token; tail = rest; next = at + 1;
		}
		while (/ [-+*/−·×]$/u.test(run)) { run = run.slice(0, -2); next -= 2; tail = ""; }
		out.push(before, "$", latex(run), "$", tail);
		i = next;
	}
	return out.join("");
}
