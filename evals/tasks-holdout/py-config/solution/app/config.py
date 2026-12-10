"""The app's settings."""
import copy
import json
import os
import re

DEFAULTS = {
    "server": {"host": "127.0.0.1", "port": 8000, "debug": False},
    "db": {"url": "sqlite:///app.db", "pool": 5, "timeout": 2.5},
    "features": ["search"],
}


def _merge(base, over):
    for key, value in over.items():
        if isinstance(value, dict) and isinstance(base.get(key), dict):
            _merge(base[key], value)
        else:
            base[key] = copy.deepcopy(value)
    return base


def _coerce(text):
    if text.lower() == "true":
        return True
    if text.lower() == "false":
        return False
    if re.fullmatch(r"[+-]?\d+", text.strip()):
        return int(text)
    try:
        return float(text)
    except ValueError:
        return text


def _set_path(config, keys, value):
    node = config
    for key in keys[:-1]:
        if not isinstance(node.get(key), dict):
            node[key] = {}
        node = node[key]
    node[keys[-1]] = value


def load_config(path=None, env=None, args=None):
    """Defaults, then the JSON file at `path`, then APP_ variables in `env`, then `--set` options in `args`."""
    config = copy.deepcopy(DEFAULTS)
    if path:
        with open(path, encoding="utf-8") as f:
            _merge(config, json.load(f))
    env = os.environ if env is None else env
    for name, value in env.items():
        if name.startswith("APP_") and len(name) > 4:
            _set_path(config, name[4:].lower().split("__"), _coerce(value))
    args = list(args or [])
    i = 0
    while i < len(args):
        if args[i] == "--set":
            if i + 1 >= len(args) or "=" not in args[i + 1]:
                raise ValueError("--set needs key=value")
            key, value = args[i + 1].split("=", 1)
            _set_path(config, key.split("."), _coerce(value))
            i += 2
        else:
            i += 1
    return config
