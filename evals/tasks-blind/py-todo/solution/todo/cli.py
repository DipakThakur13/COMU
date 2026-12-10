"""The `todo` command line."""

import re
import sys

from . import store

USAGE = "usage: todo [--file PATH] (add TEXT... | list | done ID | rm ID)"


def _fail(message, status):
    print(f"todo: {message}", file=sys.stderr)
    return status


def main(argv=None):
    args = list(sys.argv[1:] if argv is None else argv)
    path = "todo.json"
    if args[:1] == ["--file"]:
        if len(args) < 2:
            return _fail("--file needs a path", 2)
        path = args[1]
        args = args[2:]
    if not args:
        print(USAGE, file=sys.stderr)
        return 2
    command, rest = args[0], args[1:]

    if command == "list":
        data = store.load(path)
        tasks = sorted(data["tasks"], key=lambda t: (t["done"], t["id"]))
        if not tasks:
            print("no tasks")
        for task in tasks:
            print(f"[{'x' if task['done'] else ' '}] {task['id']} {task['text']}")
        return 0

    if command == "add":
        text = " ".join(rest)
        if not text:
            return _fail("add needs text", 2)
        data = store.load(path)
        task = {"id": data["next_id"], "text": text, "done": False}
        data["tasks"].append(task)
        data["next_id"] += 1
        store.save(path, data)
        print(f"added {task['id']}")
        return 0

    if command in ("done", "rm"):
        if len(rest) != 1:
            return _fail(f"{command} needs one id", 2)
        if not re.fullmatch(r"[0-9]+", rest[0]):
            return _fail(f"bad id {rest[0]!r}", 2)
        wanted = int(rest[0])
        data = store.load(path)
        task = next((t for t in data["tasks"] if t["id"] == wanted), None)
        if task is None:
            return _fail(f"no task {wanted}", 1)
        if command == "done":
            task["done"] = True
            print(f"done {wanted}")
        else:
            data["tasks"].remove(task)
            print(f"removed {wanted}")
        store.save(path, data)
        return 0

    print(USAGE, file=sys.stderr)
    return 2
