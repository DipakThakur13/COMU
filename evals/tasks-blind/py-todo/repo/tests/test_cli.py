import io
import os
import tempfile
import unittest
from contextlib import redirect_stdout

from todo.cli import main


class CliTest(unittest.TestCase):
    def test_add_then_list(self):
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "t.json")
            with redirect_stdout(io.StringIO()):
                main(["--file", path, "add", "milk"])
            out = io.StringIO()
            with redirect_stdout(out):
                main(["--file", path, "list"])
            self.assertEqual(out.getvalue(), "[ ] 1 milk\n")


if __name__ == "__main__":
    unittest.main()
