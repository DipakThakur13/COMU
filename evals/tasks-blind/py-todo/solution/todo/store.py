"""Reading and writing the to-do file."""

import json
import os
import tempfile


def load(path):
    if not os.path.exists(path):
        return {"tasks": [], "next_id": 1}
    with open(path) as f:
        data = json.load(f)
    if "next_id" not in data:
        data["next_id"] = max((t["id"] for t in data["tasks"]), default=0) + 1
    return data


def save(path, data):
    folder = os.path.dirname(os.path.abspath(path))
    fd, tmp = tempfile.mkstemp(dir=folder, prefix=".todo-", suffix=".tmp")
    try:
        with os.fdopen(fd, "w") as f:
            json.dump(data, f, indent=2)
            f.write("\n")
        os.replace(tmp, path)
    except BaseException:
        if os.path.exists(tmp):
            os.unlink(tmp)
        raise
