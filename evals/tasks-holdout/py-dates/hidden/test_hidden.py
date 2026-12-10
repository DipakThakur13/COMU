import os
import subprocess
import sys
import unittest
from datetime import date

from billing.schedule import add_months, billing_dates, next_billing_date


class Hidden(unittest.TestCase):
    def test_short_month_uses_last_day(self):
        self.assertEqual(add_months(date(2023, 1, 31), 1), date(2023, 2, 28))
        self.assertEqual(add_months(date(2024, 1, 31), 1), date(2024, 2, 29))
        self.assertEqual(add_months(date(2024, 1, 30), 1), date(2024, 2, 29))
        self.assertEqual(add_months(date(2024, 3, 31), 1), date(2024, 4, 30))
        self.assertEqual(add_months(date(2023, 1, 29), 13), date(2024, 2, 29))

    def test_negative_months(self):
        self.assertEqual(add_months(date(2024, 3, 31), -1), date(2024, 2, 29))
        self.assertEqual(add_months(date(2024, 1, 15), -1), date(2023, 12, 15))
        self.assertEqual(add_months(date(2024, 1, 31), -14), date(2022, 11, 30))

    def test_normal_days_unchanged(self):
        self.assertEqual(add_months(date(2024, 3, 15), 1), date(2024, 4, 15))
        self.assertEqual(add_months(date(2024, 11, 15), 3), date(2025, 2, 15))
        self.assertEqual(add_months(date(2024, 5, 31), 0), date(2024, 5, 31))

    def test_billing_day_returns_after_a_short_month(self):
        self.assertEqual(
            billing_dates(date(2023, 1, 31), 5),
            [date(2023, 1, 31), date(2023, 2, 28), date(2023, 3, 31), date(2023, 4, 30), date(2023, 5, 31)],
        )
        self.assertEqual(billing_dates(date(2024, 1, 30), 3), [date(2024, 1, 30), date(2024, 2, 29), date(2024, 3, 30)])
        self.assertEqual(billing_dates(date(2024, 1, 10), 3), [date(2024, 1, 10), date(2024, 2, 10), date(2024, 3, 10)])
        self.assertEqual(billing_dates(date(2024, 1, 31), 1), [date(2024, 1, 31)])

    def test_next_billing_date_keeps_the_day(self):
        self.assertEqual(next_billing_date(date(2023, 1, 31), date(2023, 3, 1)), date(2023, 3, 31))
        self.assertEqual(next_billing_date(date(2023, 1, 31), date(2023, 2, 10)), date(2023, 2, 28))
        self.assertEqual(next_billing_date(date(2023, 1, 31), date(2023, 1, 31)), date(2023, 1, 31))
        self.assertEqual(next_billing_date(date(2024, 1, 15), date(2024, 6, 16)), date(2024, 7, 15))

    def test_the_billing_job_runs(self):
        root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        r = subprocess.run([sys.executable, "-m", "jobs.run_billing"], cwd=root, capture_output=True, text=True, timeout=60)
        self.assertEqual(r.returncode, 0, r.stderr)
        lines = r.stdout.split("\n")
        self.assertIn("globex 2024-02-29", lines)
        self.assertIn("globex 2024-03-31", lines)
        self.assertIn("globex 2024-12-31", lines)


if __name__ == "__main__":
    unittest.main()
