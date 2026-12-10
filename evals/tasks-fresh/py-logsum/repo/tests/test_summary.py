import os
import subprocess
import sys
import tempfile
import unittest

from logsum.parse import parse_line
from logsum.summary import summarize


def run(log_text, *args):
    with tempfile.NamedTemporaryFile("w", suffix=".log", delete=False) as f:
        f.write(log_text)
    try:
        return subprocess.run([sys.executable, "-m", "logsum", f.name, *args], capture_output=True, text=True)
    finally:
        os.unlink(f.name)


class SummaryTest(unittest.TestCase):
    def test_parse_line(self):
        r = parse_line("2026-03-01T09:59:58Z GET /api/users 200 12ms")
        self.assertEqual((r.method, r.path, r.status, r.ms), ("GET", "/api/users", 200, 12))

    def test_counts_requests(self):
        requests = [parse_line("2026-03-01T10:00:00Z GET /a 200 1ms"), parse_line("2026-03-01T10:00:01Z GET /a 200 1ms")]
        lines = summarize(requests)
        self.assertEqual(lines[0], "requests: 2")
        self.assertIn("  /a 2", lines)

    def test_cli(self):
        out = run("2026-03-01T10:00:00Z GET /a 200 1ms\n2026-03-01T10:00:01Z GET /b 404 2ms\n")
        self.assertEqual(out.returncode, 0)
        self.assertIn("requests: 2", out.stdout.splitlines())


if __name__ == "__main__":
    unittest.main()
