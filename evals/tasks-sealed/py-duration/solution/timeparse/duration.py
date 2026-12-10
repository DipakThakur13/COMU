"""Durations such as "1h30m", "750ms" or "PT1H30M"."""

import math
import re

_UNITS = [("d", 86_400_000), ("h", 3_600_000), ("m", 60_000), ("s", 1000), ("ms", 1)]
_MS = dict(_UNITS)
_ORDER = [u for u, _ in _UNITS]
_PART = re.compile(r"(\d+(?:\.\d+)?)(ms|d|h|m|s)")
_NUM = r"(\d+(?:\.\d+)?)"
_ISO = re.compile(rf"P(?:{_NUM}D)?(?:T(?:{_NUM}H)?(?:{_NUM}M)?(?:{_NUM}S)?)?", re.IGNORECASE)


def _invalid(text):
    return ValueError(f"invalid duration: {text!r}")


def parse_duration(text):
    """The number of seconds in a duration, as a float."""
    s = text.strip()
    sign = 1
    if s.startswith("-"):
        sign = -1
        s = s[1:]
    if not s:
        raise _invalid(text)
    if s[0] in "pP":
        m = _ISO.fullmatch(s)
        if not m or all(g is None for g in m.groups()):
            raise _invalid(text)
        if "t" in s.lower() and all(g is None for g in m.groups()[1:]):
            raise _invalid(text)
        days, hours, minutes, secs = (float(g) if g else 0.0 for g in m.groups())
        total_ms = days * 86_400_000 + hours * 3_600_000 + minutes * 60_000 + secs * 1000
        return sign * total_ms / 1000
    pos = 0
    last = -1
    total_ms = 0.0
    while pos < len(s):
        m = _PART.match(s, pos)
        if not m:
            raise _invalid(text)
        rank = _ORDER.index(m.group(2))
        if rank <= last:
            raise _invalid(text)
        last = rank
        total_ms += float(m.group(1)) * _MS[m.group(2)]
        pos = m.end()
    return sign * total_ms / 1000


def format_duration(seconds):
    """The shortest "1h30m"-style form of a number of seconds, to the millisecond."""
    negative = seconds < 0
    ms = int(math.floor(abs(seconds) * 1000 + 0.5))
    if ms == 0:
        return "0s"
    parts = []
    for unit, size in _UNITS:
        count, ms = divmod(ms, size)
        if count:
            parts.append(f"{count}{unit}")
    return ("-" if negative else "") + "".join(parts)
