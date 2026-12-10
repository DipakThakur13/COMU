import argparse
import sys

from .parse import parse_line
from .summary import summarize


def main(argv=None):
    parser = argparse.ArgumentParser(prog="logsum", description="Summarize an access log.")
    parser.add_argument("file", help="the log file")
    args = parser.parse_args(argv)
    with open(args.file) as f:
        requests = [parse_line(line) for line in f if line.strip()]
    print("\n".join(summarize(requests)))
    return 0


if __name__ == "__main__":
    sys.exit(main())
