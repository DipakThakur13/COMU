"""Durations such as "90s" or "5m"."""


def parse_duration(text):
    """The number of seconds in a duration such as "90s" or "5m"."""
    text = text.strip()
    if text.endswith("s"):
        return int(text[:-1])
    if text.endswith("m"):
        return int(text[:-1]) * 60
    raise ValueError("bad duration")
