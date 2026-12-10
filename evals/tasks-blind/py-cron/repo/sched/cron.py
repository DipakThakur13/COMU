"""Cron schedules: when does a job run next?"""

from datetime import timedelta


def _matches(spec, value):
    return spec == "*" or int(spec) == value


def next_run(expr, after):
    """The next time the cron expression matches."""
    minute, hour, dom, month, dow = expr.split()
    t = after
    for _ in range(60 * 24 * 366):
        if (
            _matches(minute, t.minute)
            and _matches(hour, t.hour)
            and _matches(dom, t.day)
            and _matches(month, t.month)
            and _matches(dow, (t.weekday() + 1) % 7)
        ):
            return t
        t += timedelta(minutes=1)
    return None
