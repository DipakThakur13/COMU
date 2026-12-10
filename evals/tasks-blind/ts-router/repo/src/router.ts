export type Params = Record<string, string>;
export type Handler = (params: Params) => string;

export type Match =
  | { status: 200; handler: Handler; params: Params }
  | { status: 400 }
  | { status: 404 }
  | { status: 405; allow: string[] };

interface Route {
  method: string;
  pattern: string;
  handler: Handler;
}

export class Router {
  private routes: Route[] = [];

  add(method: string, pattern: string, handler: Handler): this {
    this.routes.push({ method, pattern, handler });
    return this;
  }

  match(method: string, path: string): Match {
    for (const route of this.routes) {
      if (route.method === method && route.pattern === path) return { status: 200, handler: route.handler, params: {} };
    }
    return { status: 404 };
  }
}
