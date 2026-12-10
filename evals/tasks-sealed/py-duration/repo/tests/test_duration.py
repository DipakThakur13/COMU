import unittest

from timeparse.duration import parse_duration


class DurationTest(unittest.TestCase):
    def test_seconds_and_minutes(self):
        self.assertEqual(parse_duration("90s"), 90)
        self.assertEqual(parse_duration("5m"), 300)


if __name__ == "__main__":
    unittest.main()
