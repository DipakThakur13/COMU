"""User-defined aliases: `name = command line`, one per line."""

from .split import split_args


def load_aliases(text):
    aliases = {}
    for raw in text.splitlines():
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        name, _, command = line.partition("=")
        aliases[name.strip()] = split_args(command.strip())
    return aliases
