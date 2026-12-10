#!/usr/bin/env node
// todo <file> add <text> | todo <file> done <n> | todo <file> list
import { existsSync } from "node:fs";
import { load, save, update } from "../lib/store.js";

const [file, command, arg] = process.argv.slice(2);

function fail(message) {
  console.error(message);
  process.exit(1);
}

async function list() {
  const todos = await load(file);
  todos.forEach((t, i) => console.log(`${i + 1}. [${t.done ? "x" : " "}] ${t.text}`));
}

async function main() {
  if (!file || !command) fail("usage: todo <file> add <text> | done <n> | list");
  if (!existsSync(file)) await save(file, []);
  if (command === "add") {
    if (!arg) fail("add needs a text");
    await update(file, todos => [...todos, { text: arg, done: false }]);
    await list();
  } else if (command === "done") {
    const n = Number(arg);
    await update(file, todos => {
      if (!Number.isInteger(n) || n < 1 || n > todos.length) fail(`no todo ${arg}`);
      return todos.map((t, i) => (i === n - 1 ? { ...t, done: true } : t));
    });
    await list();
  } else if (command === "list") {
    await list();
  } else {
    fail(`unknown command ${command}`);
  }
}

main().catch(err => fail(err.message));
