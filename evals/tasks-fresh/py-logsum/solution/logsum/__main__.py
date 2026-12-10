import argparse
import sys
from datetime import datetime, timezone

from .parse import parse_line
from .summary import summarize

SINCE_ERROR = "error: --since must look like 2026-03-01T10:00"


def read_since(text):
    if len(text) != 16:
        raise ValueError(text)
    return datetime.strptime(text, "%Y-%m-%dT%H:%M").replace(tzinfo=timezone.utc)


def main(argv=None):
    parser = argparse.ArgumentParser(prog="logsum", description="Summarize an access log.")
    parser.add_argument("file", help="the log file")
    parser.add_argument("--since", help="count only requests at or after YYYY-MM-DDTHH:MM (UTC)")
    parser.add_argument("--top", type=int, default=5, help="how many paths to list (default 5)")
    args = parser.parse_args(argv)
    since = None
    if args.since is not None:
        try:
            since = read_since(args.since)
        except ValueError:
            print(SINCE_ERROR, file=sys.stderr)
            return 2
    requests, skipped = [], 0
    with open(args.file) as f:
        for line in f:
            if not line.strip():
                continue
            try:
                request = parse_line(line)
            except ValueError:
                skipped += 1
                continue
            if since is None or request.time >= since:
                requests.append(request)
    print("\n".join(summarize(requests, args.top, skipped)))
    return 0


if __name__ == "__main__":
    sys.exit(main())
