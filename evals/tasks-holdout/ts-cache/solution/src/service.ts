import type { User, UserStore } from "./store.ts";

export class UserService {
  private store: UserStore;
  private byId = new Map<string, User>();
  private all: User[] | undefined;

  constructor(store: UserStore) {
    this.store = store;
  }

  async getUser(id: string): Promise<User | undefined> {
    const cached = this.byId.get(id);
    if (cached) return { ...cached };
    const user = await this.store.find(id);
    if (user) this.byId.set(id, { ...user });
    return user;
  }

  async listUsers(): Promise<User[]> {
    if (!this.all) this.all = await this.store.list();
    return this.all.map(u => ({ ...u }));
  }

  async createUser(name: string, email: string): Promise<User> {
    const user = await this.store.insert({ name, email });
    this.all = undefined;
    return user;
  }

  async renameUser(id: string, name: string): Promise<User | undefined> {
    const user = await this.store.update(id, { name });
    this.byId.delete(id);
    this.all = undefined;
    return user;
  }

  async deleteUser(id: string): Promise<boolean> {
    const removed = await this.store.remove(id);
    this.byId.delete(id);
    this.all = undefined;
    return removed;
  }
}
