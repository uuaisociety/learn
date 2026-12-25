/**
 * The boot stage painter ("Your map assembles", loading concept A).
 *
 * Kept byte-identical in two places: the gateway's unlock page
 * (gateway/web/src/boot/paint.ts) and the app's first paint
 * (app/components/hosted/boot/paint.ts), where it is inlined as a classic
 * <script> before hydration via Function.prototype.toString. So:
 *   - every helper lives INSIDE paintBoot (no imports, no module closures);
 *   - plain ES2020 syntax only (no spread, no class fields), so no compiler
 *     helper is ever injected outside the function body.
 *
 * Privacy (owner rule): the only persisted input is the anonymous map shape
 * in localStorage["uuais.mapShape"]: node coordinates and edge index pairs,
 * nothing else. It is validated strictly here; anything else is ignored.
 */

export interface PaintOptions {
  /** Seconds since the assembly started (0 = fresh; >0 continues a handoff). */
  elapsed: number;
  /** Start in the light tier: opacity only, no blur, drift or draw. */
  lite: boolean;
}

export interface PaintResult {
  /** Seconds until the last element has settled in the full tier. */
  total: number;
  /** True when no usable cached shape existed (the empty starter is shown). */
  starter: boolean;
}

export function paintBoot(root: HTMLElement, opts: PaintOptions): PaintResult {
  var NS = "http://www.w3.org/2000/svg";
  var MAX_NODES = 64;
  var MAX_EDGES = 128;
  // The empty starter constellation (first visit): the approved concept's
  // layout, normalised to [-1, 1] around its hub (index 0).
  var STARTER_N = [0, 0, -0.5, -0.4, 0.53, -0.39, -0.66, 0.27, 0.69, 0.33, -0.16, 0.67, 0.31, 0.75, -0.88, -0.2, 0.91, -0.07, -0.38, 1, 0.43, -0.73, -0.97, 0.67, 0.97, 0.81];
  var STARTER_E = [0, 1, 0, 2, 0, 3, 0, 4, 1, 7, 2, 10, 2, 8, 3, 11, 4, 8, 4, 12, 0, 5, 5, 9, 0, 6, 6, 12, 3, 5];

  function readShape(): { n: number[]; e: number[] } | null {
    var raw: string | null = null;
    try {
      raw = window.localStorage.getItem("uuais.mapShape");
    } catch (err) {
      return null;
    }
    if (!raw || raw.length > 8192) return null;
    var data: unknown;
    try {
      data = JSON.parse(raw);
    } catch (err) {
      return null;
    }
    if (!data || typeof data !== "object") return null;
    var keys = Object.keys(data as object).sort().join(",");
    if (keys !== "e,n,v") return null;
    var d = data as { v: unknown; n: unknown; e: unknown };
    if (d.v !== 1 || !Array.isArray(d.n) || !Array.isArray(d.e)) return null;
    var n = d.n as unknown[];
    var e = d.e as unknown[];
    if (n.length % 2 || e.length % 2 || n.length > MAX_NODES * 2 || e.length > MAX_EDGES * 2) return null;
    for (var i = 0; i < n.length; i++) {
      var c = n[i];
      if (typeof c !== "number" || !isFinite(c) || c < -1 || c > 1) return null;
    }
    var count = n.length / 2;
    for (var j = 0; j < e.length; j++) {
      var k = e[j];
      if (typeof k !== "number" || k % 1 !== 0 || k < 0 || k >= count) return null;
    }
    return { n: n as number[], e: e as number[] };
  }

  var svg = root.querySelector("svg");
  var stored = readShape();
  var starter = !stored || stored.n.length < 6;
  var shape = starter ? { n: STARTER_N, e: STARTER_E } : (stored as { n: number[]; e: number[] });
  if (!svg) return { total: 0, starter: starter };

  var W = root.clientWidth || window.innerWidth;
  var H = root.clientHeight || window.innerHeight;
  var cx = W / 2;
  var cy = H * 0.44;
  var R = Math.min(W * 0.4, H * 0.36, 360);
  var r = R > 250 ? 5.5 : 4.5;
  svg.setAttribute("viewBox", "0 0 " + W + " " + H);
  while (svg.firstChild) svg.removeChild(svg.firstChild);
  // The map and its signals share one fixed box, centred on the lock, so a
  // later resize (a phone's address bar) can't pull the dots off their lines.
  var live = root.querySelector<HTMLElement>(".uuais-boot-live");
  var layers: Array<SVGSVGElement | HTMLElement> = live ? [svg, live] : [svg];
  for (var y = 0; y < layers.length; y++) {
    var box = (layers[y] as HTMLElement).style;
    box.setProperty("inset", "auto");
    box.setProperty("left", "50%");
    box.setProperty("top", "44%");
    box.setProperty("width", W + "px");
    box.setProperty("height", H + "px");
    box.setProperty("margin", (-cy).toFixed(1) + "px 0 0 " + (-cx).toFixed(1) + "px");
  }

  var count = shape.n.length / 2;
  var pts: Array<[number, number]> = [];
  var order: number[] = [];
  for (var i = 0; i < count; i++) {
    pts.push([cx + (shape.n[2 * i] as number) * R, cy + (shape.n[2 * i + 1] as number) * R]);
    order.push(i);
  }
  // Ripple outward: inner concepts settle first, the rim last.
  var dist = function (p: [number, number]) {
    return Math.hypot(p[0] - cx, p[1] - cy);
  };
  order.sort(function (a, b) {
    return dist(pts[a] as [number, number]) - dist(pts[b] as [number, number]);
  });
  var rank: number[] = [];
  for (var o = 0; o < order.length; o++) rank[order[o] as number] = o;
  var span = Math.max(count - 1, 1);
  var NODE_STAGGER = 0.7;
  var NODE_START = 0.08;
  var EDGE_START = 0.5;
  var EDGE_DUR = 0.8;

  var edgeGroup = document.createElementNS(NS, "g");
  var nodeGroup = document.createElementNS(NS, "g");
  svg.appendChild(edgeGroup);
  svg.appendChild(nodeGroup);

  var last = 0;
  var routes: string[][] = [];
  for (var j = 0; j < shape.e.length; j += 2) {
    var a = shape.e[j] as number;
    var b = shape.e[j + 1] as number;
    var pa = pts[a] as [number, number];
    var pb = pts[b] as [number, number];
    var len = Math.hypot(pb[0] - pa[0], pb[1] - pa[1]);
    if (len < 0.5) continue;
    var line = document.createElementNS(NS, "line") as SVGLineElement;
    line.setAttribute("x1", pa[0].toFixed(1));
    line.setAttribute("y1", pa[1].toFixed(1));
    line.setAttribute("x2", pb[0].toFixed(1));
    line.setAttribute("y2", pb[1].toFixed(1));
    line.setAttribute("class", "e");
    // Signals travel outward, from the concept nearer the hub.
    var out = (rank[a] as number) < (rank[b] as number);
    var from = out ? pa : pb;
    var to = out ? pb : pa;
    routes.push([from[0].toFixed(1), from[1].toFixed(1), to[0].toFixed(1), to[1].toFixed(1)]);
    var delay = EDGE_START + (Math.max(rank[a] as number, rank[b] as number) / span) * NODE_STAGGER;
    line.style.setProperty("--len", len.toFixed(1));
    line.style.setProperty("--d", delay.toFixed(3) + "s");
    last = Math.max(last, delay + EDGE_DUR);
    edgeGroup.appendChild(line);
  }
  for (var m = 0; m < count; m++) {
    var p = pts[m] as [number, number];
    var hub = starter && m === 0;
    var circle = document.createElementNS(NS, "circle") as SVGCircleElement;
    circle.setAttribute("cx", p[0].toFixed(1));
    circle.setAttribute("cy", p[1].toFixed(1));
    circle.setAttribute("r", String(hub ? r + 3.5 : r));
    circle.setAttribute("class", hub ? "n hub" : "n");
    var ang = Math.atan2(p[1] - cy, p[0] - cx);
    var pull = dist(p) < 1 ? 0 : -28;
    circle.style.setProperty("--dx", (Math.cos(ang) * pull).toFixed(1) + "px");
    circle.style.setProperty("--dy", (Math.sin(ang) * pull).toFixed(1) + "px");
    var nd = NODE_START + ((rank[m] as number) / span) * NODE_STAGGER;
    circle.style.setProperty("--d", nd.toFixed(3) + "s");
    last = Math.max(last, nd + 0.9);
    nodeGroup.appendChild(circle);
  }

  // Once the map stands, signals keep travelling along its connections until
  // the page is ready. HTML dots moved by transform and opacity only, so they
  // keep running while the main thread is busy hydrating.
  var MAX_SIGNALS = 16;
  var SIGNAL_CYCLE = 3.6;
  var signals = live ? Math.min(routes.length, MAX_SIGNALS) : 0;
  if (live) while (live.firstChild) live.removeChild(live.firstChild);
  for (var q = 0; q < signals; q++) {
    var route = routes[Math.floor((q * routes.length) / signals)] as string[];
    var dot = document.createElement("i");
    dot.style.setProperty("--x1", route[0] + "px");
    dot.style.setProperty("--y1", route[1] + "px");
    dot.style.setProperty("--x2", route[2] + "px");
    dot.style.setProperty("--y2", route[3] + "px");
    // Golden-ratio phases: evenly spread for any count, never in step.
    var start = (opts.lite ? 0.4 : last * 0.8) + ((q * 0.618) % 1) * SIGNAL_CYCLE;
    dot.style.setProperty("--d", start.toFixed(3) + "s");
    (live as HTMLElement).appendChild(dot);
  }
  // A map without connections has nothing to travel along: the status breathes.
  root.classList.toggle("is-still", signals === 0);

  root.style.setProperty("--t", Math.max(0, opts.elapsed).toFixed(3) + "s");
  root.classList.toggle("is-starter", starter);
  root.classList.toggle("is-lite", opts.lite);
  return { total: last, starter: starter };
}

/**
 * The runtime slow-frame check, shared by every UUAIS motion surface.
 * It samples requestAnimationFrame only while an animation is playing
 * (cheap: one timestamp compare per frame), and reports "slow" once it has
 * seen `limit` frames longer than `longMs`. Callers then settle their motion
 * to its end state (a short cross-fade) and remember the verdict for the tab
 * in sessionStorage["uuais.motion"] = "lite" (a device trait, not content).
 * `remember` is false where long frames are expected for other reasons (the
 * app's first paint, while React hydrates): that run settles but says
 * nothing about the device.
 */
export function watchFrames(durationMs: number, onSlow: () => void, remember = true, longMs = 50, limit = 3): () => void {
  var stopped = false;
  var long = 0;
  var prev = 0;
  var end = performance.now() + durationMs;
  function tick(now: number) {
    if (stopped) return;
    if (prev && now - prev > longMs) long++;
    prev = now;
    if (long >= limit) {
      stopped = true;
      if (remember) {
        try {
          window.sessionStorage.setItem("uuais.motion", "lite");
        } catch (err) {
          /* storage unavailable: the verdict stays in this document */
        }
      }
      onSlow();
      return;
    }
    if (now < end) requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);
  return function () {
    stopped = true;
  };
}

/** True when motion should start in the light tier for this tab. */
export function prefersLiteMotion(): boolean {
  var reduce = false;
  try {
    reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch (err) {
    reduce = false;
  }
  var known = false;
  try {
    known = window.sessionStorage.getItem("uuais.motion") === "lite";
  } catch (err) {
    known = false;
  }
  return reduce || known;
}
