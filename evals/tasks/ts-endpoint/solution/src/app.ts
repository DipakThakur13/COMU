import { Router } from "./router.ts";
import { TodoStore } from "./store.ts";

export function createApp(store = new TodoStore()): Router {
  const notFound = { status: 404, body: { error: "not found" } };
  return new Router()
    .on("GET", "/todos", req => {
      const done = req.query?.done;
      if (done === undefined) return { status: 200, body: store.list() };
      if (done !== "true" && done !== "false") return { status: 400, body: { error: "bad done filter" } };
      return { status: 200, body: store.list().filter(t => t.done === (done === "true")) };
    })
    .on("POST", "/todos", req => {
      const title = (req.body as { title?: unknown } | undefined)?.title;
      if (typeof title !== "string" || !title.trim()) return { status: 400, body: { error: "title required" } };
      return { status: 201, body: store.add(title.trim()) };
    })
    .on("GET", "/todos/:id", (_req, params) => {
      const todo = store.get(Number(params.id));
      return todo ? { status: 200, body: todo } : notFound;
    })
    .on("PATCH", "/todos/:id/toggle", (_req, params) => {
      const todo = store.toggle(Number(params.id));
      return todo ? { status: 200, body: todo } : notFound;
    })
    .on("DELETE", "/todos/:id", (_req, params) => (store.remove(Number(params.id)) ? { status: 204, body: null } : notFound));
}
