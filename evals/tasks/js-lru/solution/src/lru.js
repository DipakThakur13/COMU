export class LRUCache {
  #map = new Map();
  constructor({ max, ttlMs, now = Date.now } = {}) {
    if (!Number.isInteger(max) || max <= 0) throw new RangeError("max must be a positive integer");
    this.max = max;
    this.ttlMs = ttlMs;
    this.now = now;
  }
  #expired(e) {
    return e.ttl !== undefined && this.now() - e.at >= e.ttl;
  }
  set(key, value, { ttlMs } = {}) {
    this.#map.delete(key);
    this.#map.set(key, { value, at: this.now(), ttl: ttlMs ?? this.ttlMs });
    while (this.#map.size > this.max) this.#map.delete(this.#map.keys().next().value);
    return this;
  }
  get(key) {
    const e = this.#map.get(key);
    if (!e) return undefined;
    if (this.#expired(e)) {
      this.#map.delete(key);
      return undefined;
    }
    this.#map.delete(key);
    this.#map.set(key, e);
    return e.value;
  }
  has(key) {
    const e = this.#map.get(key);
    return !!e && !this.#expired(e);
  }
  delete(key) {
    return this.#map.delete(key);
  }
  clear() {
    this.#map.clear();
  }
  get size() {
    return this.keys().length;
  }
  keys() {
    return [...this.#map].filter(([, e]) => !this.#expired(e)).map(([k]) => k).reverse();
  }
}
