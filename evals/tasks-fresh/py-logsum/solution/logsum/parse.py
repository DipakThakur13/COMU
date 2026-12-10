"""Reads access-log lines."""
from collections import namedtuple
from datetime import datetime, timezone

Request = namedtuple("Request", "time method path status ms")


def parse_time(text):
    moment = datetime.fromisoformat(text)
    if moment.tzinfo is None:
        raise ValueError(f"no offset in {text}")
    return moment.astimezone(timezone.utc)


def parse_line(line):
    """`2026-03-01T09:59:58Z GET /api/users 200 12ms` -> Request; ValueError when unreadable."""
    parts = line.split()
    if len(parts) != 5:
        raise ValueError(f"expected 5 fields: {line!r}")
    time, method, path, status, ms = parts
    if not status.isdigit() or not 100 <= int(status) <= 599:
        raise ValueError(f"bad status {status!r}")
    if not ms.endswith("ms") or not ms[:-2].isdigit():
        raise ValueError(f"bad duration {ms!r}")
    return Request(parse_time(time), method, path, int(status), int(ms[:-2]))
