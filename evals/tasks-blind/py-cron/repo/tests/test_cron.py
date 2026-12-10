import unittest
from datetime import datetime

from sched.cron import next_run


class CronTest(unittest.TestCase):
    def test_fixed_time(self):
        self.assertEqual(next_run("30 10 * * *", datetime(2026, 3, 1, 9, 0)), datetime(2026, 3, 1, 10, 30))


if __name__ == "__main__":
    unittest.main()
