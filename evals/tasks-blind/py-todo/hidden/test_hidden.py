import json
import os
import subprocess
import sys
import tempfile
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


class Todo:
    def __init__(self, folder):
        self.folder = folder
        self.path = os.path.join(folder, "list.json")

    def run(self, *args, default_file=False):
        cmd = [sys.executable, "-m", "todo"] + ([] if default_file else ["--file", self.path]) + list(args)
        env = dict(os.environ, PYTHONPATH=ROOT)
        return subprocess.run(cmd, cwd=self.folder, env=env, capture_output=True, text=True, timeout=30)

    def ok(self, *args):
        done = self.run(*args)
        if done.returncode != 0:
            raise AssertionError(f"todo {' '.join(args)} exited {done.returncode}: {done.stderr}")
        return done.stdout.splitlines()

    def raw(self):
        with open(self.path, "rb") as f:
            return f.read()


class Hidden(unittest.TestCase):
    def setUp(self):
        self._dir = tempfile.TemporaryDirectory()
        self.todo = Todo(self._dir.name)

    def tearDown(self):
        self._dir.cleanup()

    def test_add_takes_all_words(self):
        self.assertEqual(self.todo.ok("add", "buy", "milk"), ["added 1"])
        self.assertEqual(self.todo.ok("add", "call Bob"), ["added 2"])
        self.assertEqual(self.todo.ok("list"), ["[ ] 1 buy milk", "[ ] 2 call Bob"])

    def test_add_needs_text(self):
        done = self.todo.run("add")
        self.assertEqual(done.returncode, 2)
        self.assertEqual(done.stderr.strip(), "todo: add needs text")
        self.assertFalse(os.path.exists(self.todo.path))

    def test_ids_never_reused(self):
        for text in ["a", "b", "c"]:
            self.todo.ok("add", text)
        self.assertEqual(self.todo.ok("rm", "3"), ["removed 3"])
        self.assertEqual(self.todo.ok("add", "d"), ["added 4"])
        self.assertEqual(self.todo.ok("rm", "1"), ["removed 1"])
        self.assertEqual(self.todo.ok("add", "e"), ["added 5"])
        self.assertEqual(self.todo.ok("rm", "5"), ["removed 5"])
        self.assertEqual(self.todo.ok("rm", "4"), ["removed 4"])
        self.assertEqual(self.todo.ok("rm", "2"), ["removed 2"])
        self.assertEqual(self.todo.ok("add", "f"), ["added 6"])
        self.assertEqual(json.loads(self.todo.raw())["next_id"], 7)

    def test_old_file_without_next_id(self):
        with open(self.todo.path, "w") as f:
            json.dump({"tasks": [{"id": 2, "text": "x", "done": False}, {"id": 5, "text": "y", "done": True}]}, f)
        self.assertEqual(self.todo.ok("add", "z"), ["added 6"])
        with open(self.todo.path, "w") as f:
            json.dump({"tasks": []}, f)
        self.assertEqual(self.todo.ok("add", "z"), ["added 1"])

    def test_missing_task(self):
        self.todo.ok("add", "a")
        before = self.todo.raw()
        for command in ["done", "rm"]:
            with self.subTest(command=command):
                done = self.todo.run(command, "7")
                self.assertEqual(done.returncode, 1)
                self.assertEqual(done.stderr.strip(), "todo: no task 7")
                self.assertNotIn("Traceback", done.stderr)
                self.assertEqual(self.todo.raw(), before)

    def test_bad_id(self):
        self.todo.ok("add", "a")
        for command, value in [("done", "x"), ("rm", "1.5"), ("done", "-1")]:
            with self.subTest(value=value):
                done = self.todo.run(command, value)
                self.assertEqual(done.returncode, 2)
                self.assertEqual(done.stderr.strip(), f"todo: bad id '{value}'")

    def test_done_and_rm_say_what_they_did(self):
        self.todo.ok("add", "a")
        self.todo.ok("add", "b")
        self.assertEqual(self.todo.ok("done", "2"), ["done 2"])
        self.assertEqual(self.todo.ok("rm", "1"), ["removed 1"])
        self.assertEqual(self.todo.ok("list"), ["[x] 2 b"])

    def test_list_order(self):
        for text in ["a", "b", "c", "d"]:
            self.todo.ok("add", text)
        self.todo.ok("done", "3")
        self.todo.ok("done", "1")
        self.assertEqual(self.todo.ok("list"), ["[ ] 2 b", "[ ] 4 d", "[x] 1 a", "[x] 3 c"])

    def test_list_never_writes(self):
        self.assertEqual(self.todo.ok("list"), ["no tasks"])
        self.assertFalse(os.path.exists(self.todo.path))
        with open(self.todo.path, "w") as f:
            f.write('{"tasks":[{"id":1,"text":"a","done":false}],"next_id":2}')
        before = self.todo.raw()
        self.assertEqual(self.todo.ok("list"), ["[ ] 1 a"])
        self.assertEqual(self.todo.raw(), before)

    def test_no_tasks_left(self):
        self.todo.ok("add", "a")
        self.todo.ok("rm", "1")
        self.assertEqual(self.todo.ok("list"), ["no tasks"])

    def test_default_file_in_current_folder(self):
        done = self.todo.run("add", "here", default_file=True)
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertTrue(os.path.exists(os.path.join(self.todo.folder, "todo.json")))


if __name__ == "__main__":
    unittest.main()
