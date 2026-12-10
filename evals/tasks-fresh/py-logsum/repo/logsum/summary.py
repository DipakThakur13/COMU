"""Builds the summary lines."""
from collections import Counter


def summarize(requests, top=5):
    counts = Counter(r.path for r in requests)
    lines = [f"requests: {len(requests)}"]
    lines.append("top paths:")
    for path, n in counts.most_common(top):
        lines.append(f"  {path} {n}")
    return lines
