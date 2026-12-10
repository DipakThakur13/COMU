import json
import sys

from build.order import order


def main(argv):
    with open(argv[0]) as f:
        tasks = json.load(f)
    for name in order(tasks):
        print(name)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
