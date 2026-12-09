#!/usr/bin/env node
import { parseArgs, usage } from "../lib/args.js";
import { cleanup } from "../lib/cleanup.js";

let options;
try {
  options = parseArgs(process.argv.slice(2));
} catch (err) {
  console.error(`cleanup: ${err.message}`);
  console.error(usage());
  process.exit(2);
}
if (options.help) {
  console.log(usage());
  process.exit(0);
}
const removed = cleanup(options.dir, options.days, path => console.log(`deleted ${path}`));
console.log(`${removed} files deleted`);
