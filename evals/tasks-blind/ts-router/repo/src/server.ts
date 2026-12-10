import { Router } from "./router.ts";

export function app(): Router {
  return new Router()
    .add("GET", "/health", () => "ok")
    .add("GET", "/users", () => "all users")
    .add("GET", "/users/:id", p => `user ${p.id}`)
    .add("GET", "/users/me", () => "me")
    .add("DELETE", "/users/:id", p => `deleted ${p.id}`)
    .add("GET", "/static/*", p => `file ${p["*"]}`);
}

export function handle(router: Router, method: string, path: string): { status: number; body: string } {
  const m = router.match(method, path);
  if (m.status === 200) return { status: 200, body: m.handler(m.params) };
  return { status: m.status, body: "" };
}
