"""Reading INI settings files."""

import re


class IniError(Exception):
    pass


_SECTION = re.compile(r"\[([^\]]+)\]")


def load_ini(text):
    """The file's sections, each a dict of its keys and values, with references replaced."""
    raw = {}
    section = None
    last = None
    for n, line in enumerate(text.splitlines(), 1):
        stripped = line.strip()
        if not stripped:
            last = None
            continue
        if stripped[0] in "#;":
            continue
        if line[0] in " \t" and last is not None:
            sec, key = last
            raw[sec][key] += "\n" + stripped
            continue
        m = _SECTION.fullmatch(stripped)
        if m:
            name = m.group(1)
            if name in raw:
                raise IniError(f"line {n}: duplicate section [{name}]")
            raw[name] = {}
            section = name
            last = None
            continue
        cuts = [i for i in (stripped.find("="), stripped.find(":")) if i >= 0]
        if not cuts or min(cuts) == 0 or not stripped[: min(cuts)].strip():
            raise IniError(f"line {n}: expected [section] or key = value")
        if section is None:
            raise IniError(f"line {n}: key before any section")
        cut = min(cuts)
        key = stripped[:cut].strip().lower()
        if key in raw[section]:
            raise IniError(f"line {n}: duplicate key {key} in [{section}]")
        raw[section][key] = stripped[cut + 1:].strip()
        last = (section, key)

    done = {}

    def resolve(sec, key, stack):
        if (sec, key) in done:
            return done[(sec, key)]
        if (sec, key) in stack:
            raise IniError(f"cycle of references through {key} in [{sec}]")
        value = raw[sec][key]
        out = []
        i = 0
        while i < len(value):
            if value.startswith("$$", i):
                out.append("$")
                i += 2
            elif value.startswith("${", i):
                j = value.find("}", i)
                if j < 0:
                    raise IniError(f"unclosed reference in {key} in [{sec}]")
                ref = value[i + 2:j]
                rsec, _, rkey = ref.rpartition(":")
                rsec = rsec if _ else sec
                rkey = rkey.strip().lower()
                if rsec not in raw or rkey not in raw[rsec]:
                    raise IniError(f"unknown reference ${{{ref}}} in {key} in [{sec}]")
                out.append(resolve(rsec, rkey, stack | {(sec, key)}))
                i = j + 1
            else:
                out.append(value[i])
                i += 1
        done[(sec, key)] = "".join(out)
        return done[(sec, key)]

    return {sec: {key: resolve(sec, key, frozenset()) for key in keys} for sec, keys in raw.items()}
