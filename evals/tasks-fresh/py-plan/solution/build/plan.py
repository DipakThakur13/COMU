import json
import sys

from build.order import CycleError, UnknownTaskError, order


def main(argv):
    with open(argv[0]) as f:
        tasks = json.load(f)
    try:
        names = order(tasks)
    except (UnknownTaskError, CycleError) as e:
        print(f"error: {e}", file=sys.stderr)
        return 1
    for name in names:
        print(name)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
