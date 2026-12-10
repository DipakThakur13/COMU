import { NdjsonParser } from "./ndjson.js";

/** Reads every record from a readable stream of NDJSON. */
export function readFeed(stream) {
  return new Promise((resolve, reject) => {
    const records = [];
    const parser = new NdjsonParser(r => records.push(r), reject);
    stream.on("data", chunk => parser.write(chunk));
    stream.on("end", () => {
      parser.end();
      resolve(records);
    });
    stream.on("error", reject);
  });
}
