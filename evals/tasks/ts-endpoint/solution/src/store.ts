export interface Todo {
  id: number;
  title: string;
  done: boolean;
}

export class TodoStore {
  private todos = new Map<number, Todo>();
  private nextId = 1;

  add(title: string): Todo {
    const todo: Todo = { id: this.nextId++, title, done: false };
    this.todos.set(todo.id, todo);
    return todo;
  }

  list(): Todo[] {
    return [...this.todos.values()];
  }

  get(id: number): Todo | undefined {
    return this.todos.get(id);
  }

  toggle(id: number): Todo | undefined {
    const todo = this.todos.get(id);
    if (todo) todo.done = !todo.done;
    return todo;
  }

  remove(id: number): boolean {
    return this.todos.delete(id);
  }
}
