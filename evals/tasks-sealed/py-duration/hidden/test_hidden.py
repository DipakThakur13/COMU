import unittest

from timeparse.duration import format_duration, parse_duration
from timeparse.schedule import parse_interval


class Hidden(unittest.TestCase):
    def test_old_forms(self):
        self.assertEqual(parse_duration("90s"), 90)
        self.assertEqual(parse_duration("5m"), 300)

    def test_compound(self):
        self.assertEqual(parse_duration("1h30m"), 5400)
        self.assertEqual(parse_duration("2d4h"), 187200)
        self.assertEqual(parse_duration("750ms"), 0.75)
        self.assertEqual(parse_duration("1m30s"), 90)
        self.assertEqual(parse_duration("1d1h1m1s500ms"), 90061.5)
        self.assertIsInstance(parse_duration("1h"), float)

    def test_decimals(self):
        self.assertEqual(parse_duration("1.5h"), 5400)
        self.assertEqual(parse_duration("0.5s"), 0.5)
        self.assertEqual(parse_duration("2.5m"), 150)

    def test_order_and_repeats(self):
        for text in ["30m1h", "1h1h", "1s1m", "500ms1s", "1m1m"]:
            with self.subTest(text=text):
                with self.assertRaises(ValueError):
                    parse_duration(text)

    def test_spaces_and_sign(self):
        self.assertEqual(parse_duration("  1h30m \n"), 5400)
        self.assertEqual(parse_duration("-1h30m"), -5400)
        self.assertEqual(parse_duration(" -90s"), -90)

    def test_iso(self):
        self.assertEqual(parse_duration("PT1H30M"), 5400)
        self.assertEqual(parse_duration("P2DT4H"), 187200)
        self.assertEqual(parse_duration("PT0.5S"), 0.5)
        self.assertEqual(parse_duration("pt1h"), 3600)
        self.assertEqual(parse_duration("P1D"), 86400)
        self.assertEqual(parse_duration("-PT1M"), -60)

    def test_iso_needs_parts(self):
        for text in ["P", "PT", "P1DT", "P1H", "PT1D"]:
            with self.subTest(text=text):
                with self.assertRaises(ValueError):
                    parse_duration(text)

    def test_invalid_message(self):
        for text in ["5 minutes", "", "1h 30m", "h", "1.h", "-", "1x"]:
            with self.subTest(text=text):
                with self.assertRaises(ValueError) as ctx:
                    parse_duration(text)
                self.assertEqual(str(ctx.exception), f"invalid duration: {text!r}")

    def test_format(self):
        self.assertEqual(format_duration(5400), "1h30m")
        self.assertEqual(format_duration(0.75), "750ms")
        self.assertEqual(format_duration(90061.5), "1d1h1m1s500ms")
        self.assertEqual(format_duration(-90), "-1m30s")
        self.assertEqual(format_duration(0), "0s")
        self.assertEqual(format_duration(86400), "1d")
        self.assertEqual(format_duration(3600.0), "1h")

    def test_format_rounds_half_away_from_zero(self):
        self.assertEqual(format_duration(0.0015), "2ms")
        self.assertEqual(format_duration(-0.0015), "-2ms")
        self.assertEqual(format_duration(0.0004), "0s")
        self.assertEqual(format_duration(59.9996), "1m")

    def test_round_trip(self):
        for seconds in [0.001, 1, 59.999, 61, 3600, 3661.25, 90061.5, -7322.5, 172800.003]:
            with self.subTest(seconds=seconds):
                self.assertAlmostEqual(parse_duration(format_duration(seconds)), seconds, places=6)

    def test_schedule_still_works(self):
        self.assertEqual(parse_interval({"every": "1h30m"}), 5400)
        self.assertEqual(parse_interval({}), 60)
        with self.assertRaises(ValueError):
            parse_interval({"every": "500ms"})


if __name__ == "__main__":
    unittest.main()
