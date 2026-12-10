const SKIPPED = new Set(["__proto__", "constructor", "prototype"]);

function isPlain(value) {
  if (value === null || typeof value !== "object") return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function copy(value) {
  if (Array.isArray(value)) return value.map(copy);
  if (isPlain(value)) return into({}, value);
  return value;
}

function into(target, source) {
  for (const key of Object.keys(source)) {
    if (SKIPPED.has(key)) continue;
    const value = source[key];
    if (value === undefined) continue;
    const current = Object.prototype.hasOwnProperty.call(target, key) ? target[key] : undefined;
    if (isPlain(value) && isPlain(current)) into(current, value);
    else target[key] = copy(value);
  }
  return target;
}

export function merge(...layers) {
  const out = {};
  for (const layer of layers) {
    if (layer === undefined || layer === null) continue;
    if (!isPlain(layer)) throw new TypeError("merge: a layer must be a plain object");
    into(out, layer);
  }
  return out;
}
