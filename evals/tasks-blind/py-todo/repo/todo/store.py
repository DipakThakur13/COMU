"""Reading and writing the to-do file."""

import json
import os


def load(path):
    if not os.path.exists(path):
        return {"tasks": []}
    with open(path) as f:
        return json.load(f)


def save(path, data):
    with open(path, "w") as f:
        json.dump(data, f, indent=2)
