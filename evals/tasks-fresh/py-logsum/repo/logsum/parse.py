"""Reads access-log lines."""
from collections import namedtuple

Request = namedtuple("Request", "time method path status ms")


def parse_line(line):
    """`2026-03-01T09:59:58Z GET /api/users 200 12ms` -> Request."""
    time, method, path, status, ms = line.split()
    return Request(time, method, path, int(status), int(ms.rstrip("ms")))
