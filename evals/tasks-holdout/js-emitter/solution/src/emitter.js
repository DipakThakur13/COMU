// A small event emitter used across the app.
export class Emitter {
  constructor() {
    this.listeners = new Map();
  }

  on(name, fn) {
    if (!this.listeners.has(name)) this.listeners.set(name, []);
    this.listeners.get(name).push(fn);
    return this;
  }

  once(name, fn) {
    const wrapper = (...args) => {
      this.off(name, wrapper);
      fn(...args);
    };
    wrapper.original = fn;
    return this.on(name, wrapper);
  }

  off(name, fn) {
    const list = this.listeners.get(name);
    if (!list) return this;
    const i = list.findIndex(l => l === fn || l.original === fn);
    if (i !== -1) list.splice(i, 1);
    return this;
  }

  emit(name, ...args) {
    const list = this.listeners.get(name);
    if (!list || list.length === 0) {
      if (name === "error") throw args[0] instanceof Error ? args[0] : new Error("Unhandled error event");
      return false;
    }
    for (const fn of [...list]) fn(...args);
    return true;
  }

  listenerCount(name) {
    return this.listeners.get(name)?.length ?? 0;
  }
}
