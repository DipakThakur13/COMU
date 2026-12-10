"""Builds the summary lines."""
from collections import Counter

CLASSES = "2345"


def summarize(requests, top=5, skipped=0):
    lines = [f"requests: {len(requests)}"]
    by_class = Counter(str(r.status)[0] for r in requests)
    lines.append("status: " + " ".join(f"{c}xx={by_class[c]}" for c in CLASSES))
    counts = Counter(r.path for r in requests)
    lines.append("top paths:")
    for path, n in sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))[:top]:
        lines.append(f"  {path} {n}")
    if skipped:
        lines.append(f"skipped: {skipped}")
    return lines
