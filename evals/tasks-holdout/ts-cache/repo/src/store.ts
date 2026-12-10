// The user table. In production this is a remote database and every call is slow, so the
// service in service.ts caches what it reads. Like a database, it hands out copies.
export interface User {
  id: string;
  name: string;
  email: string;
}

export class UserStore {
  private rows: User[] = [];
  private nextId = 1;

  async find(id: string): Promise<User | undefined> {
    const row = this.rows.find(u => u.id === id);
    return row ? { ...row } : undefined;
  }

  async list(): Promise<User[]> {
    return this.rows.map(u => ({ ...u }));
  }

  async insert(data: { name: string; email: string }): Promise<User> {
    const row: User = { id: String(this.nextId++), ...data };
    this.rows.push(row);
    return { ...row };
  }

  async update(id: string, changes: Partial<Omit<User, "id">>): Promise<User | undefined> {
    const row = this.rows.find(u => u.id === id);
    if (!row) return undefined;
    Object.assign(row, changes);
    return { ...row };
  }

  async remove(id: string): Promise<boolean> {
    const before = this.rows.length;
    this.rows = this.rows.filter(u => u.id !== id);
    return this.rows.length < before;
  }
}
