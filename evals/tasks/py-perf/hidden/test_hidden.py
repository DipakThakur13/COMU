import copy, random, time, unittest

from dedupe import find_duplicates, merge_records


def ref_dups(records, key):
    seen, out = {}, []
    for r in records:
        seen[r[key]] = seen.get(r[key], 0) + 1
    done = set()
    for r in records:
        v = r[key]
        if seen[v] > 1 and v not in done:
            out.append(v)
            done.add(v)
    return out


def ref_merge(records, key):
    out = {}
    for r in records:
        out.setdefault(r[key], {}).update(r)
    return list(out.values())


class Hidden(unittest.TestCase):
    def sample(self, n, k, seed):
        rnd = random.Random(seed)
        return [{"id": rnd.randrange(k), "v": i, "x" if i % 2 else "y": i} for i in range(n)]

    def test_same_results(self):
        for seed in range(20):
            data = self.sample(60, 25, seed)
            before = copy.deepcopy(data)
            self.assertEqual(find_duplicates(data, "id"), ref_dups(data, "id"))
            self.assertEqual(merge_records(data, "id"), ref_merge(data, "id"))
            self.assertEqual(data, before, "input was modified")

    def test_mixed_key_types(self):
        data = [{"k": 1}, {"k": "1"}, {"k": 1.0}, {"k": (1, 2)}, {"k": (1, 2)}, {"k": "1"}]
        self.assertEqual(find_duplicates(data, "k"), ref_dups(data, "k"))
        self.assertEqual(merge_records(data, "k"), ref_merge(data, "k"))

    def test_fast(self):
        data = self.sample(200_000, 50_000, 7)
        t = time.perf_counter()
        find_duplicates(data, "id")
        merge_records(data, "id")
        self.assertLess(time.perf_counter() - t, 3.0)
