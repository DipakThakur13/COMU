import unittest
from datetime import datetime as dt

from sched.cron import next_run
from sched.jobs import next_runs


class Hidden(unittest.TestCase):
    def test_strictly_after_and_whole_minutes(self):
        self.assertEqual(next_run("* * * * *", dt(2026, 3, 1, 10, 0, 30, 500)), dt(2026, 3, 1, 10, 1))
        self.assertEqual(next_run("30 10 * * *", dt(2026, 3, 1, 10, 30)), dt(2026, 3, 2, 10, 30))
        self.assertEqual(next_run("30 10 * * *", dt(2026, 3, 1, 9, 0)), dt(2026, 3, 1, 10, 30))
        r = next_run("* * * * *", dt(2026, 3, 1, 10, 0, 59))
        self.assertEqual((r.second, r.microsecond), (0, 0))

    def test_lists_ranges_and_steps(self):
        self.assertEqual(next_run("0,30 * * * *", dt(2026, 3, 1, 10, 0)), dt(2026, 3, 1, 10, 30))
        self.assertEqual(next_run("*/15 9-17 * * *", dt(2026, 3, 1, 17, 50)), dt(2026, 3, 2, 9, 0))
        self.assertEqual(next_run("10-30/10 * * * *", dt(2026, 3, 1, 10, 25)), dt(2026, 3, 1, 10, 30))
        self.assertEqual(next_run("10-30/10 * * * *", dt(2026, 3, 1, 10, 30)), dt(2026, 3, 1, 11, 10))
        self.assertEqual(next_run("5/20 * * * *", dt(2026, 3, 1, 10, 26)), dt(2026, 3, 1, 10, 45))
        self.assertEqual(next_run("5/20 * * * *", dt(2026, 3, 1, 10, 46)), dt(2026, 3, 1, 11, 5))
        self.assertEqual(next_run("0 1-3,22 * * *", dt(2026, 3, 1, 3, 0)), dt(2026, 3, 1, 22, 0))

    def test_names_in_any_case(self):
        self.assertEqual(next_run("0 9 * jan,JUL Mon", dt(2026, 3, 1)), dt(2026, 7, 6, 9, 0))
        self.assertEqual(next_run("0 12 * feb-apr/2 wed", dt(2026, 2, 26)), dt(2026, 4, 1, 12, 0))

    def test_sunday_is_0_and_7(self):
        self.assertEqual(next_run("0 0 * * 7", dt(2026, 3, 4, 12, 0)), dt(2026, 3, 8))
        self.assertEqual(next_run("0 0 * * 0", dt(2026, 3, 4, 12, 0)), dt(2026, 3, 8))
        self.assertEqual(next_run("0 0 * * sun", dt(2026, 3, 4, 12, 0)), dt(2026, 3, 8))
        self.assertEqual(next_run("0 0 * * 5-7", dt(2026, 3, 9)), dt(2026, 3, 13))

    def test_day_of_month_or_day_of_week(self):
        self.assertEqual(next_run("0 0 13 * fri", dt(2026, 3, 1)), dt(2026, 3, 6))
        self.assertEqual(next_run("0 0 13 * fri", dt(2026, 3, 7)), dt(2026, 3, 13))
        self.assertEqual(next_run("0 0 1 * */2", dt(2026, 3, 1)), dt(2026, 3, 3))
        self.assertEqual(next_run("0 0 15 * 5-7", dt(2026, 3, 1)), dt(2026, 3, 6))

    def test_one_day_field_restricted(self):
        self.assertEqual(next_run("0 0 13 * *", dt(2026, 3, 1)), dt(2026, 3, 13))
        self.assertEqual(next_run("0 0 * * fri", dt(2026, 3, 1)), dt(2026, 3, 6))

    def test_rolls_over_months_and_years(self):
        self.assertEqual(next_run("0 0 1 1 *", dt(2026, 12, 31, 23, 59)), dt(2027, 1, 1))
        self.assertEqual(next_run("59 23 31 12 *", dt(2026, 12, 31, 23, 59)), dt(2027, 12, 31, 23, 59))
        self.assertEqual(next_run("0 0 31 * *", dt(2026, 4, 1)), dt(2026, 5, 31))

    def test_leap_day(self):
        self.assertEqual(next_run("0 0 29 2 *", dt(2026, 3, 1)), dt(2028, 2, 29))

    def test_never(self):
        for expr in ["0 0 30 2 *", "0 0 31 4,6,9,11 *"]:
            with self.subTest(expr=expr):
                with self.assertRaises(ValueError):
                    next_run(expr, dt(2026, 3, 1))

    def test_bad_expressions(self):
        bad = [
            "* * * *", "* * * * * *", "", "60 * * * *", "* 24 * * *", "* * 0 * *", "* * 32 * *",
            "* * * 0 *", "* * * 13 *", "* * * * 8", "5-1 * * * *", "*/0 * * * *", "*/x * * * *",
            "a * * * *", "1,,2 * * * *", "* * * foo *", "* * * * fr", "-1 * * * *", "1-2-3 * * * *",
        ]
        for expr in bad:
            with self.subTest(expr=expr):
                with self.assertRaises(ValueError):
                    next_run(expr, dt(2026, 3, 1))

    def test_next_runs_moves_on(self):
        self.assertEqual(
            next_runs("0 */6 * * *", dt(2026, 3, 1, 5, 0), 4),
            [dt(2026, 3, 1, 6), dt(2026, 3, 1, 12), dt(2026, 3, 1, 18), dt(2026, 3, 2, 0)],
        )
        self.assertEqual(next_runs("30 10 * * *", dt(2026, 3, 1, 10, 30), 2), [dt(2026, 3, 2, 10, 30), dt(2026, 3, 3, 10, 30)])


if __name__ == "__main__":
    unittest.main()
