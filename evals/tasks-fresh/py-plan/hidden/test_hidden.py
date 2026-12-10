import json
import os
import subprocess
import sys
import tempfile
import unittest

from build import order as order_module
from build.order import order

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def plan(tasks):
    with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as f:
        json.dump(tasks, f)
    try:
        return subprocess.run([sys.executable, "-m", "build.plan", f.name], cwd=ROOT, capture_output=True, text=True, timeout=30)
    finally:
        os.unlink(f.name)


class Hidden(unittest.TestCase):
    def test_alphabetical_among_ready(self):
        self.assertEqual(order({"b": [], "a": [], "c": ["b"]}), ["a", "b", "c"])

    def test_same_order_whatever_the_listing(self):
        tasks = {"app": ["lib", "assets"], "lib": ["core"], "assets": [], "core": [], "docs": []}
        expected = ["assets", "core", "docs", "lib", "app"]
        self.assertEqual(order(tasks), expected)
        self.assertEqual(order(dict(reversed(list(tasks.items())))), expected)

    def test_each_after_what_it_needs(self):
        tasks = {f"t{i}": [f"t{j}" for j in range(i) if (i * 7 + j) % 3 == 0] for i in range(20)}
        result = order(tasks)
        self.assertEqual(sorted(result), sorted(tasks))
        for name, deps in tasks.items():
            for dep in deps:
                self.assertLess(result.index(dep), result.index(name))

    def test_empty(self):
        self.assertEqual(order({}), [])

    def test_unknown_task(self):
        with self.assertRaises(order_module.UnknownTaskError) as cm:
            order({"app": ["lib"]})
        self.assertIsInstance(cm.exception, ValueError)
        self.assertEqual(str(cm.exception), "unknown task 'lib' needed by 'app'")
        self.assertEqual((cm.exception.task, cm.exception.needed_by), ("lib", "app"))

    def test_cycle(self):
        with self.assertRaises(order_module.CycleError) as cm:
            order({"a": ["b"], "b": ["c"], "c": ["a"]})
        self.assertIsInstance(cm.exception, ValueError)
        self.assertEqual(cm.exception.cycle, ["a", "b", "c", "a"])
        self.assertEqual(str(cm.exception), "a -> b -> c -> a")

    def test_cycle_starts_at_its_first_task(self):
        with self.assertRaises(order_module.CycleError) as cm:
            order({"m": ["k"], "k": ["z"], "z": ["m"], "a": []})
        self.assertEqual(cm.exception.cycle, ["k", "z", "m", "k"])

    def test_cycle_with_tasks_outside_it(self):
        with self.assertRaises(order_module.CycleError) as cm:
            order({"d": ["c"], "c": ["a"], "a": ["b"], "b": ["c"], "e": []})
        self.assertEqual(cm.exception.cycle, ["a", "b", "c", "a"])

    def test_task_that_needs_itself(self):
        with self.assertRaises(order_module.CycleError) as cm:
            order({"x": [], "a": ["a"]})
        self.assertEqual(cm.exception.cycle, ["a", "a"])

    def test_cli_prints_the_order(self):
        res = plan({"b": [], "a": [], "c": ["b"]})
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertEqual(res.stdout, "a\nb\nc\n")

    def test_cli_cycle(self):
        res = plan({"a": ["b"], "b": ["c"], "c": ["a"]})
        self.assertEqual(res.returncode, 1)
        self.assertEqual(res.stderr, "error: a -> b -> c -> a\n")
        self.assertEqual(res.stdout, "")

    def test_cli_unknown(self):
        res = plan({"app": ["lib"]})
        self.assertEqual(res.returncode, 1)
        self.assertEqual(res.stderr, "error: unknown task 'lib' needed by 'app'\n")


if __name__ == "__main__":
    unittest.main()
