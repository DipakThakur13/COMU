"""The app's settings."""
import json

DEFAULTS = {
    "server": {"host": "127.0.0.1", "port": 8000, "debug": False},
    "db": {"url": "sqlite:///app.db", "pool": 5, "timeout": 2.5},
    "features": ["search"],
}


def load_config(path=None):
    """The defaults, overridden by the JSON file at `path` if one is given."""
    config = dict(DEFAULTS)
    if path:
        with open(path, encoding="utf-8") as f:
            config.update(json.load(f))
    return config
