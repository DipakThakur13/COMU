"""Starts the app with its settings: python3 -m app.server [config.json] [--set key=value ...]"""
import sys

from app.config import load_config


def main(argv):
    path = argv[0] if argv and not argv[0].startswith("--") else None
    rest = argv[1:] if path else argv
    config = load_config(path, args=rest)
    s = config["server"]
    print(f"listening on {s['host']}:{s['port']} (debug={s['debug']}), db pool {config['db']['pool']}")


if __name__ == "__main__":
    main(sys.argv[1:])
