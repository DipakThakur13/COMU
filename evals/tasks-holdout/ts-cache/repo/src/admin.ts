import type { UserService } from "./service.ts";

/** The admin page lists users by name. */
export async function adminUserNames(service: UserService): Promise<string[]> {
  const users = await service.listUsers();
  return users.sort((a, b) => a.name.localeCompare(b.name)).map(u => u.name);
}
