import json
import sys

from billing import compute_order_total


def main(argv):
    lines = json.loads(argv[1])
    print(f"{compute_order_total(lines):.2f}")


if __name__ == "__main__":
    main(sys.argv)
