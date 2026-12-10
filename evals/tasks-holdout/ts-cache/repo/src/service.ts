import type { User, UserStore } from "./store.ts";

export class UserService {
  private store: UserStore;
  private byId = new Map<string, User>();
  private all: User[] | undefined;

  constructor(store: UserStore) {
    this.store = store;
  }

  async getUser(id: string): Promise<User | undefined> {
    if (this.byId.has(id)) return this.byId.get(id);
    const user = await this.store.find(id);
    if (user) this.byId.set(id, user);
    return user;
  }

  async listUsers(): Promise<User[]> {
    if (!this.all) this.all = await this.store.list();
    return this.all;
  }

  async createUser(name: string, email: string): Promise<User> {
    return this.store.insert({ name, email });
  }

  async renameUser(id: string, name: string): Promise<User | undefined> {
    return this.store.update(id, { name });
  }

  async deleteUser(id: string): Promise<boolean> {
    return this.store.remove(id);
  }
}
