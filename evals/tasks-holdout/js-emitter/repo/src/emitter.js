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
    return this.on(name, wrapper);
  }

  off(name, fn) {
    const list = this.listeners.get(name);
    if (!list) return this;
    const i = list.indexOf(fn);
    if (i !== -1) list.splice(i, 1);
    return this;
  }

  emit(name, ...args) {
    const list = this.listeners.get(name);
    if (!list) return false;
    for (let i = 0; i < list.length; i++) list[i](...args);
    return list.length > 0;
  }

  listenerCount(name) {
    return this.listeners.get(name)?.length ?? 0;
  }
}
