def find_duplicates(records, key):
    counts = {}
    for r in records:
        counts[r[key]] = counts.get(r[key], 0) + 1
    out, seen = [], set()
    for r in records:
        v = r[key]
        if counts[v] > 1 and v not in seen:
            seen.add(v)
            out.append(v)
    return out


def merge_records(records, key):
    merged = {}
    for r in records:
        if r[key] in merged:
            merged[r[key]].update(r)
        else:
            merged[r[key]] = dict(r)
    return list(merged.values())
