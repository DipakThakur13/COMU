"""Reading INI settings files."""


class IniError(Exception):
    pass


def load_ini(text):
    """The file's sections, each a dict of its keys and values."""
    data = {}
    section = None
    for line in text.splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        if line.startswith("["):
            section = line[1:-1]
            data[section] = {}
        else:
            key, value = line.split("=", 1)
            data[section][key.strip()] = value.strip()
    return data
