"""Finding and merging duplicate records."""


def find_duplicates(records, key):
    """Values of `key` that appear more than once, in order of first appearance."""
    dups = []
    for i, r in enumerate(records):
        v = r[key]
        if v in dups:
            continue
        for other in records[i + 1:]:
            if other[key] == v:
                dups.append(v)
                break
    return dups


def merge_records(records, key):
    """One record per value of `key`, in order of first appearance; later fields override earlier ones.

    The input records are not modified.
    """
    merged = []
    for r in records:
        for m in merged:
            if m[key] == r[key]:
                m.update(r)
                break
        else:
            merged.append(dict(r))
    return merged
