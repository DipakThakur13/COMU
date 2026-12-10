import unittest

from textutil.wrap import fill, wrap


class WrapTest(unittest.TestCase):
    def test_breaks_between_words(self):
        self.assertEqual(wrap("the quick brown fox", 10), ["the quick", "brown fox"])

    def test_fill_joins_lines(self):
        self.assertEqual(fill("the quick brown fox", 10), "the quick\nbrown fox")


if __name__ == "__main__":
    unittest.main()
