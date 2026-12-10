import unittest
from datetime import date

from billing.schedule import add_months, billing_dates


class ScheduleTest(unittest.TestCase):
    def test_add_months(self):
        self.assertEqual(add_months(date(2024, 3, 15), 1), date(2024, 4, 15))
        self.assertEqual(add_months(date(2024, 11, 15), 3), date(2025, 2, 15))

    def test_billing_dates(self):
        self.assertEqual(billing_dates(date(2024, 1, 10), 3), [date(2024, 1, 10), date(2024, 2, 10), date(2024, 3, 10)])


if __name__ == "__main__":
    unittest.main()
