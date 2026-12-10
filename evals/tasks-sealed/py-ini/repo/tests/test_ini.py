import unittest

from conf.ini import load_ini


class IniTest(unittest.TestCase):
    def test_sections_and_keys(self):
        self.assertEqual(load_ini("[a]\nx = 1\n[b]\ny = 2\n"), {"a": {"x": "1"}, "b": {"y": "2"}})


if __name__ == "__main__":
    unittest.main()
