"""The `todo` command line."""

import argparse

from . import store


def main(argv=None):
    parser = argparse.ArgumentParser(prog="todo")
    parser.add_argument("--file", default="todo.json")
    sub = parser.add_subparsers(dest="command", required=True)
    add = sub.add_parser("add")
    add.add_argument("text")
    sub.add_parser("list")
    done = sub.add_parser("done")
    done.add_argument("id", type=int)
    rm = sub.add_parser("rm")
    rm.add_argument("id", type=int)
    args = parser.parse_args(argv)

    data = store.load(args.file)
    tasks = data["tasks"]
    if args.command == "add":
        task = {"id": len(tasks) + 1, "text": args.text, "done": False}
        tasks.append(task)
        store.save(args.file, data)
        print(f"added {task['id']}")
    elif args.command == "list":
        for task in tasks:
            print(f"[{'x' if task['done'] else ' '}] {task['id']} {task['text']}")
        store.save(args.file, data)
    elif args.command == "done":
        task = next(t for t in tasks if t["id"] == args.id)
        task["done"] = True
        store.save(args.file, data)
    elif args.command == "rm":
        tasks.remove(next(t for t in tasks if t["id"] == args.id))
        store.save(args.file, data)
    return 0
