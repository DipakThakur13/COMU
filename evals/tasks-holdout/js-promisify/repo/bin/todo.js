#!/usr/bin/env node
// todo <file> add <text> | todo <file> done <n> | todo <file> list
import { existsSync } from "node:fs";
import { load, save, update } from "../lib/store.js";

const [file, command, arg] = process.argv.slice(2);

function fail(message) {
  console.error(message);
  process.exit(1);
}

function list() {
  load(file, (err, todos) => {
    if (err) return fail(err.message);
    todos.forEach((t, i) => console.log(`${i + 1}. [${t.done ? "x" : " "}] ${t.text}`));
  });
}

if (!file || !command) fail("usage: todo <file> add <text> | done <n> | list");

function start(next) {
  if (existsSync(file)) return next();
  save(file, [], err => (err ? fail(err.message) : next()));
}

start(() => {
  if (command === "add") {
    if (!arg) fail("add needs a text");
    update(file, todos => [...todos, { text: arg, done: false }], err => (err ? fail(err.message) : list()));
  } else if (command === "done") {
    const n = Number(arg);
    update(
      file,
      todos => {
        if (!Number.isInteger(n) || n < 1 || n > todos.length) fail(`no todo ${arg}`);
        return todos.map((t, i) => (i === n - 1 ? { ...t, done: true } : t));
      },
      err => (err ? fail(err.message) : list())
    );
  } else if (command === "list") {
    list();
  } else {
    fail(`unknown command ${command}`);
  }
});
