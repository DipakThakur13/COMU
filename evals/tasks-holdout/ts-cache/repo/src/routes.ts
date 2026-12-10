import type { UserService } from "./service.ts";

export interface Response {
  status: number;
  body: unknown;
}

export async function handle(service: UserService, method: string, path: string, body?: { name?: string; email?: string }): Promise<Response> {
  const m = path.match(/^\/users(?:\/([^/]+))?$/);
  if (!m) return { status: 404, body: { error: "not found" } };
  const id = m[1];
  if (!id && method === "GET") return { status: 200, body: await service.listUsers() };
  if (!id && method === "POST") {
    if (!body?.name || !body?.email) return { status: 400, body: { error: "name and email are required" } };
    return { status: 201, body: await service.createUser(body.name, body.email) };
  }
  if (id && method === "GET") {
    const user = await service.getUser(id);
    return user ? { status: 200, body: user } : { status: 404, body: { error: "no such user" } };
  }
  if (id && method === "PATCH") {
    if (!body?.name) return { status: 400, body: { error: "name is required" } };
    const user = await service.renameUser(id, body.name);
    return user ? { status: 200, body: user } : { status: 404, body: { error: "no such user" } };
  }
  if (id && method === "DELETE") {
    return (await service.deleteUser(id)) ? { status: 204, body: null } : { status: 404, body: { error: "no such user" } };
  }
  return { status: 405, body: { error: "method not allowed" } };
}
