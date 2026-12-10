"""The job table: when each job runs."""

from .cron import next_run


def next_runs(expr, after, count):
    """The next `count` run times after `after`."""
    times = []
    t = after
    for _ in range(count):
        t = next_run(expr, t)
        times.append(t)
    return times
