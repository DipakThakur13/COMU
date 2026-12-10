import os
import subprocess
import sys
import tempfile
import unittest


def run(lines, *args):
    with tempfile.NamedTemporaryFile("w", suffix=".log", delete=False) as f:
        f.write("\n".join(lines) + "\n")
    try:
        return subprocess.run([sys.executable, "-m", "logsum", f.name, *args], capture_output=True, text=True, timeout=30)
    finally:
        os.unlink(f.name)


def out(lines, *args):
    done = run(lines, *args)
    if done.returncode != 0:
        raise AssertionError(f"exit {done.returncode}: {done.stderr}")
    return done.stdout.splitlines()


def req(path, status=200, time="2026-03-01T10:00:00Z", method="GET"):
    return f"{time} {method} {path} {status} 5ms"


class HiddenTest(unittest.TestCase):
    def test_old_output_kept(self):
        self.assertEqual(out([req("/a"), req("/b"), req("/a")]), [
            "requests: 3", "status: 2xx=3 3xx=0 4xx=0 5xx=0", "top paths:", "  /a 2", "  /b 1",
        ])

    def test_status_classes(self):
        lines = out([req("/a", 200), req("/a", 204), req("/b", 301), req("/c", 404), req("/d", 500), req("/d", 503)])
        self.assertEqual(lines[:2], ["requests: 6", "status: 2xx=2 3xx=1 4xx=1 5xx=2"])

    def test_ties_in_alphabetical_order(self):
        lines = out([req("/b"), req("/d"), req("/b"), req("/c"), req("/a"), req("/c"), req("/c"), req("/a")])
        self.assertEqual(lines[3:], ["  /c 3", "  /a 2", "  /b 2", "  /d 1"])

    def test_top(self):
        log = [req("/b"), req("/b"), req("/a"), req("/a"), req("/c"), req("/c"), req("/c")]
        self.assertEqual(out(log, "--top", "2")[3:], ["  /c 3", "  /a 2"])
        many = [req(f"/p{i}") for i in range(7)]
        self.assertEqual(out(many)[3:], ["  /p0 1", "  /p1 1", "  /p2 1", "  /p3 1", "  /p4 1"])

    def test_unreadable_lines_skipped_and_counted(self):
        log = [
            req("/a"),
            "2026-03-01T10:00:00Z GET /a 200",
            "2026-03-01T10:00:00Z GET /a abc 5ms",
            "yesterday GET /a 200 5ms",
            "2026-03-01T10:00:00Z GET /a 200 fast",
            "2026-03-01T10:00:00Z GET /a 999 5ms",
            "",
            "   ",
            req("/b", 404),
        ]
        self.assertEqual(out(log), [
            "requests: 2", "status: 2xx=1 3xx=0 4xx=1 5xx=0", "top paths:", "  /a 1", "  /b 1", "skipped: 5",
        ])

    def test_no_skipped_line_when_nothing_skipped(self):
        self.assertFalse(any(line.startswith("skipped") for line in out([req("/a"), "", req("/b")])))

    def test_since_at_or_after(self):
        log = [
            req("/early", time="2026-03-01T09:59:59Z"),
            req("/on-time", time="2026-03-01T10:00:00Z"),
            req("/late", 500, time="2026-03-01T10:00:01Z"),
        ]
        self.assertEqual(out(log, "--since", "2026-03-01T10:00"), [
            "requests: 2", "status: 2xx=1 3xx=0 4xx=0 5xx=1", "top paths:", "  /late 1", "  /on-time 1",
        ])

    def test_since_with_offsets(self):
        log = [
            req("/east", time="2026-03-01T11:30:00+02:00"),
            req("/west", time="2026-03-01T09:30:00-01:00"),
            req("/utc", time="2026-03-01T10:15:00Z"),
            req("/next-day", time="2026-03-02T00:30:00+05:30"),
        ]
        self.assertEqual(out(log, "--since", "2026-03-01T10:00")[3:], ["  /next-day 1", "  /utc 1", "  /west 1"])

    def test_bad_since(self):
        for value in ["2026-03-01", "yesterday", "2026-02-30T10:00", "2026-03-01T25:00", "2026-03-01 10:00"]:
            done = run([req("/a")], "--since", value)
            self.assertEqual(done.returncode, 2, value)
            self.assertEqual(done.stderr.strip(), "error: --since must look like 2026-03-01T10:00", value)
            self.assertEqual(done.stdout, "", value)

    def test_since_and_skipped(self):
        log = [
            req("/old", time="2026-03-01T09:00:00Z"),
            "not a request",
            req("/new", time="2026-03-01T11:00:00Z"),
        ]
        self.assertEqual(out(log, "--since", "2026-03-01T10:00"), [
            "requests: 1", "status: 2xx=1 3xx=0 4xx=0 5xx=0", "top paths:", "  /new 1", "skipped: 1",
        ])


if __name__ == "__main__":
    unittest.main()
