/** Small DOM helpers. Text is always inserted as text, never as HTML. */
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: { className?: string; text?: string; attrs?: Record<string, string> } = {},
  ...children: (Node | string | null | undefined | false)[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (props.className) node.className = props.className;
  if (props.text !== undefined) node.textContent = props.text;
  for (const [name, value] of Object.entries(props.attrs ?? {})) node.setAttribute(name, value);
  for (const child of children) if (child !== null && child !== undefined && child !== false) node.append(child);
  return node;
}

export const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** A plain button for dense lists, where a host widget per row would be heavy. */
export function plainButton(
  className: string,
  onClick: () => void,
  signal: AbortSignal,
  ...children: (Node | string | null | undefined | false)[]
): HTMLButtonElement {
  const button = el("button", { className, attrs: { type: "button" } }, ...children);
  button.addEventListener("click", onClick, { signal });
  return button;
}

/** An external link that opens in a new window without referrer or opener. */
export function externalLink(href: string, label: string, className = "lh-ca-link"): HTMLAnchorElement {
  const a = el("a", { className, text: label, attrs: { href, target: "_blank", rel: "noopener noreferrer" } });
  return a;
}

export function formatDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

export function progressBar(done: number, total: number, label: string): HTMLElement {
  const pct = total ? Math.round((done / total) * 100) : 0;
  const fill = el("span", { className: "lh-ca-progress-fill" });
  fill.style.width = `${pct}%`;
  return el(
    "div",
    { className: "lh-ca-progress", attrs: { role: "progressbar", "aria-label": label, "aria-valuemin": "0", "aria-valuemax": String(total), "aria-valuenow": String(done) } },
    fill,
  );
}

export const ICON_PATHS = {
  // A folded map.
  map: "M9 4.5 3.5 6.5v13l5.5-2 6 2 5.5-2v-13l-5.5 2-6-2Zm0 0v13m6-11v13",
  // A document with lines: a syllabus.
  syllabus: "M7 3.5h7l4 4v13H7a1.5 1.5 0 0 1-1.5-1.5V5A1.5 1.5 0 0 1 7 3.5Zm7 0v4h4M9 12h6m-6 3.5h6",
  refresh: "M20 11a8 8 0 1 0-2.3 5.7M20 4.5V11h-6.5",
};
export const icon = (path: string) =>
  `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${path}"/></svg>`;
