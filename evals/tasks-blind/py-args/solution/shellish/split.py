"""Splitting a command line into arguments, and joining them back."""

import re

_SPACE = " \t\n"
_SAFE = re.compile(r"[A-Za-z0-9_\-./=:,@%+]+")


def split_args(line):
    """Splits a command line into arguments, the way a shell would."""
    args = []
    current = []
    started = False
    i = 0
    n = len(line)
    while i < n:
        ch = line[i]
        if ch in _SPACE:
            if started:
                args.append("".join(current))
                current = []
                started = False
            i += 1
        elif ch == "\\":
            if i + 1 >= n:
                raise ValueError("trailing backslash")
            if line[i + 1] == "\n":
                i += 2
                continue
            current.append(line[i + 1])
            started = True
            i += 2
        elif ch == "'":
            end = line.find("'", i + 1)
            if end < 0:
                raise ValueError(f"unclosed quote at {i}")
            current.append(line[i + 1:end])
            started = True
            i = end + 1
        elif ch == '"':
            start = i
            started = True
            i += 1
            while True:
                if i >= n:
                    raise ValueError(f"unclosed quote at {start}")
                c = line[i]
                if c == '"':
                    i += 1
                    break
                if c == "\\" and i + 1 < n and line[i + 1] in '"\\$`':
                    current.append(line[i + 1])
                    i += 2
                else:
                    current.append(c)
                    i += 1
        else:
            current.append(ch)
            started = True
            i += 1
    if started:
        args.append("".join(current))
    return args


def join_args(args):
    """A line that split_args turns back into args."""
    out = []
    for arg in args:
        if _SAFE.fullmatch(arg):
            out.append(arg)
        else:
            out.append("'" + arg.replace("'", "'\\''") + "'")
    return " ".join(out)
