import argparse, re, sys
from collections import Counter

WORD = re.compile(r"[A-Za-z0-9']+")


def main(argv=None):
    p = argparse.ArgumentParser(prog="wordfreq")
    p.add_argument("--top", type=int, default=10)
    p.add_argument("--min-length", type=int, default=1)
    p.add_argument("--ignore-case", action="store_true")
    p.add_argument("--stopwords")
    p.add_argument("files", nargs="+")
    a = p.parse_args(argv)
    stop = set()
    if a.stopwords:
        for line in open(a.stopwords, encoding="utf-8"):
            line = line.strip()
            if line and not line.startswith("#"):
                stop.add(line.lower() if a.ignore_case else line)
    counts = Counter()
    for path in a.files:
        try:
            text = open(path, encoding="utf-8").read()
        except OSError:
            print(f"wordfreq: cannot read {path}", file=sys.stderr)
            return 2
        for raw in WORD.findall(text):
            w = raw.strip("'")
            if not w:
                continue
            if a.ignore_case:
                w = w.lower()
            if len(w) < a.min_length or w in stop:
                continue
            counts[w] += 1
    for w, n in sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))[: a.top]:
        print(f"{n}\t{w}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
