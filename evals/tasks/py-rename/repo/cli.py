import json
import sys

from billing import calc_total


def main(argv):
    lines = json.loads(argv[1])
    print(f"{calc_total(lines):.2f}")


if __name__ == "__main__":
    main(sys.argv)
