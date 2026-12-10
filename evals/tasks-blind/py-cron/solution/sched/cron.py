"""Cron schedules: when does a job run next?"""

import re
from datetime import datetime, timedelta

_MONTHS = {n: i + 1 for i, n in enumerate("jan feb mar apr may jun jul aug sep oct nov dec".split())}
_DAYS = {n: i for i, n in enumerate("sun mon tue wed thu fri sat".split())}
_FIELDS = [(0, 59, {}), (0, 23, {}), (1, 31, {}), (1, 12, _MONTHS), (0, 7, _DAYS)]
_YEARS = 5


def _value(text, lo, hi, names):
    key = text.lower()
    if key in names:
        value = names[key]
    elif re.fullmatch(r"[0-9]+", text):
        value = int(text)
    else:
        raise ValueError(f"not a value: {text!r}")
    if not lo <= value <= hi:
        raise ValueError(f"{value} is outside {lo}-{hi}")
    return value


def _field(text, lo, hi, names):
    values = set()
    for item in text.split(","):
        base, slash, step_text = item.partition("/")
        step = 1
        if slash:
            if not re.fullmatch(r"[0-9]+", step_text) or int(step_text) == 0:
                raise ValueError(f"bad step in {item!r}")
            step = int(step_text)
        if base == "*":
            start, end = lo, hi
        elif "-" in base:
            a, _, b = base.partition("-")
            start, end = _value(a, lo, hi, names), _value(b, lo, hi, names)
            if start > end:
                raise ValueError(f"range {item!r} runs backwards")
        else:
            start = _value(base, lo, hi, names)
            end = hi if slash else start
        values.update(range(start, end + 1, step))
    return values


def parse(expr):
    parts = expr.split()
    if len(parts) != 5:
        raise ValueError(f"a cron expression has five fields, not {len(parts)}")
    minutes, hours, doms, months, dows = (_field(p, *f) for p, f in zip(parts, _FIELDS))
    dows = {d % 7 for d in dows}
    return minutes, hours, doms, months, dows, parts[2] != "*", parts[4] != "*"


def next_run(expr, after):
    """The first minute strictly after `after` that the expression matches."""
    minutes, hours, doms, months, dows, dom_restricted, dow_restricted = parse(expr)
    start = after.replace(second=0, microsecond=0) + timedelta(minutes=1)
    first = start.date()
    for i in range(_YEARS * 366 + 1):
        day = first + timedelta(days=i)
        if day.month not in months:
            continue
        dom_ok = day.day in doms
        dow_ok = (day.weekday() + 1) % 7 in dows
        if not ((dom_ok or dow_ok) if dom_restricted and dow_restricted else (dom_ok and dow_ok)):
            continue
        for hour in sorted(hours):
            for minute in sorted(minutes):
                t = datetime(day.year, day.month, day.day, hour, minute)
                if t >= start:
                    return t
    raise ValueError(f"{expr!r} never runs in the next {_YEARS} years")
