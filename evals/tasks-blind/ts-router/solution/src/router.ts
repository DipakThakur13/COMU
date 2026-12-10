export type Params = Record<string, string>;
export type Handler = (params: Params) => string;

export type Match =
  | { status: 200; handler: Handler; params: Params }
  | { status: 400 }
  | { status: 404 }
  | { status: 405; allow: string[] };

interface Route {
  method: string;
  segments: string[];
  handler: Handler;
  order: number;
}

function split(path: string): string[] {
  let p = path;
  const q = p.indexOf("?");
  if (q >= 0) p = p.slice(0, q);
  if (p.length > 1 && p.endsWith("/")) p = p.slice(0, -1);
  if (p === "/" || p === "") return [];
  return p.replace(/^\//, "").split("/");
}

/** Raw captures when the route matches the segments, else undefined; ranks for precedence. */
function tryRoute(route: Route, segs: string[]): { raw: Params; ranks: number[] } | undefined {
  const raw: Params = {};
  const ranks: number[] = [];
  const pat = route.segments;
  for (let i = 0; i < pat.length; i++) {
    const p = pat[i];
    if (p === "*" && i === pat.length - 1) {
      if (segs.length <= i) return undefined;
      raw["*"] = segs.slice(i).join("/");
      ranks.push(2);
      return { raw, ranks };
    }
    if (i >= segs.length) return undefined;
    if (p.startsWith(":")) {
      if (segs[i] === "") return undefined;
      raw[p.slice(1)] = segs[i];
      ranks.push(1);
    } else {
      if (p !== segs[i]) return undefined;
      ranks.push(0);
    }
  }
  return segs.length === pat.length ? { raw, ranks } : undefined;
}

function compare(a: number[], b: number[]): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}

export class Router {
  private routes: Route[] = [];

  add(method: string, pattern: string, handler: Handler): this {
    this.routes.push({ method: method.toUpperCase(), segments: split(pattern), handler, order: this.routes.length });
    return this;
  }

  match(method: string, path: string): Match {
    const segs = split(path);
    const matching = this.routes
      .map(route => ({ route, hit: tryRoute(route, segs) }))
      .filter((x): x is { route: Route; hit: { raw: Params; ranks: number[] } } => x.hit !== undefined);
    if (matching.length === 0) return { status: 404 };
    const m = method.toUpperCase();
    let candidates = matching.filter(x => x.route.method === m);
    if (candidates.length === 0 && m === "HEAD") candidates = matching.filter(x => x.route.method === "GET");
    if (candidates.length === 0) {
      const allow = new Set(matching.map(x => x.route.method));
      if (allow.has("GET")) allow.add("HEAD");
      return { status: 405, allow: [...allow].sort() };
    }
    candidates.sort((a, b) => compare(a.hit.ranks, b.hit.ranks) || a.route.order - b.route.order);
    const best = candidates[0];
    const params: Params = {};
    for (const [key, value] of Object.entries(best.hit.raw)) {
      if (key === "*") {
        params[key] = value;
        continue;
      }
      try {
        params[key] = decodeURIComponent(value);
      } catch {
        return { status: 400 };
      }
    }
    return { status: 200, handler: best.route.handler, params };
  }
}
