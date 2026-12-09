export interface Request {
  method: string;
  url: string;
  body?: unknown;
  query?: Record<string, string>;
}

export interface Response {
  status: number;
  body: unknown;
}

type Handler = (req: Request, params: Record<string, string>) => Response;

interface Route {
  method: string;
  parts: string[];
  handler: Handler;
}

export class Router {
  private routes: Route[] = [];

  on(method: string, pattern: string, handler: Handler): this {
    this.routes.push({ method, parts: pattern.split("/").filter(Boolean), handler });
    return this;
  }

  handle(req: Request): Response {
    const [path, search = ""] = req.url.split("?");
    const query = Object.fromEntries(new URLSearchParams(search));
    const segments = path.split("/").filter(Boolean);
    for (const route of this.routes) {
      if (route.method !== req.method || route.parts.length !== segments.length) continue;
      const params: Record<string, string> = {};
      const matches = route.parts.every((part, i) => {
        if (part.startsWith(":")) {
          params[part.slice(1)] = decodeURIComponent(segments[i]);
          return true;
        }
        return part === segments[i];
      });
      if (matches) return route.handler({ ...req, query }, params);
    }
    return { status: 404, body: { error: "not found" } };
  }
}
