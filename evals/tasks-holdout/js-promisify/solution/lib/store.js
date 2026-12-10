// A JSON file store. Each function takes a Node-style callback, cb(err, result), or returns a
// Promise when called without one.
import { readFile, writeFile } from "node:fs/promises";

function both(promise, cb) {
  if (typeof cb !== "function") return promise;
  promise.then(
    result => cb(null, result),
    err => cb(err)
  );
  return undefined;
}

async function loadAsync(path) {
  return JSON.parse(await readFile(path, "utf8"));
}

async function saveAsync(path, data) {
  await writeFile(path, JSON.stringify(data, null, 2) + "\n");
}

async function updateAsync(path, fn) {
  const data = await loadAsync(path);
  const next = await fn(data);
  await saveAsync(path, next);
  return next;
}

export function load(path, cb) {
  return both(loadAsync(path), cb);
}

export function save(path, data, cb) {
  return both(saveAsync(path, data), cb && (err => cb(err || null)));
}

/** Loads the file, passes its data to fn, saves what fn returns, and gives back the new data. */
export function update(path, fn, cb) {
  return both(updateAsync(path, fn), cb);
}
