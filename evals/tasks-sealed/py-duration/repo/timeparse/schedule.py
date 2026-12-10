"""Job intervals from the scheduler's config."""

from .duration import parse_duration


def parse_interval(job):
    """Seconds between runs of a job: its "every" setting, at least one second."""
    seconds = parse_duration(job.get("every", "60s"))
    if seconds < 1:
        raise ValueError(f"interval too short: {job.get('every')}")
    return seconds
