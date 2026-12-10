// A JSON file store with Node-style callbacks: cb(err, result).
import { readFile, writeFile } from "node:fs";

export function load(path, cb) {
  readFile(path, "utf8", (err, text) => {
    if (err) return cb(err);
    let data;
    try {
      data = JSON.parse(text);
    } catch (e) {
      return cb(e);
    }
    cb(null, data);
  });
}

export function save(path, data, cb) {
  writeFile(path, JSON.stringify(data, null, 2) + "\n", err => cb(err || null));
}

/** Loads the file, passes its data to fn, saves what fn returns, and gives back the new data. */
export function update(path, fn, cb) {
  load(path, (err, data) => {
    if (err) return cb(err);
    const next = fn(data);
    save(path, next, err2 => {
      if (err2) return cb(err2);
      cb(null, next);
    });
  });
}
