import unittest

from textutil.wrap import fill, wrap

LOREM = (
    "Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore "
    "supercalifragilisticexpialidocious et dolore magna aliqua. Ut enim ad minim veniam, quis nostrud "
    "exercitation ullamco laboris nisi ut aliquip ex ea commodo consequat.\n\n  \nDuis aute irure dolor "
    "in reprehenderit in voluptate velit esse cillum dolore eu fugiat nulla pariatur."
)


class Hidden(unittest.TestCase):
    def test_breaks_between_words(self):
        self.assertEqual(wrap("the quick brown fox", 10), ["the quick", "brown fox"])

    def test_long_word_then_short(self):
        self.assertEqual(wrap("abcdefghij k", 4), ["abcd", "efgh", "ij k"])

    def test_long_word_after_words(self):
        self.assertEqual(wrap("ab cdefghij", 4), ["ab", "cdef", "ghij"])

    def test_long_word_that_divides_evenly(self):
        self.assertEqual(wrap("abcdefgh ij", 4), ["abcd", "efgh", "ij"])

    def test_word_exactly_width(self):
        self.assertEqual(wrap("abcd ef", 4), ["abcd", "ef"])

    def test_whitespace_runs(self):
        self.assertEqual(wrap("a  b\tc\nd", 10), ["a b c d"])

    def test_whitespace_at_the_ends(self):
        self.assertEqual(wrap("  hello   world  ", 20), ["hello world"])

    def test_paragraphs(self):
        self.assertEqual(wrap("one two\n\nthree", 20), ["one two", "", "three"])

    def test_blank_line_with_whitespace(self):
        self.assertEqual(wrap("one\n  \t \ntwo", 20), ["one", "", "two"])

    def test_extra_blank_lines(self):
        self.assertEqual(wrap("\n\none\n\n\n\ntwo\n\n", 20), ["one", "", "two"])

    def test_no_words(self):
        self.assertEqual(wrap("", 5), [])
        self.assertEqual(wrap("   \n \t\n", 5), [])

    def test_no_line_longer_than_width(self):
        for width in (1, 3, 7, 12, 30):
            lines = wrap(LOREM, width)
            self.assertTrue(all(len(line) <= width for line in lines), (width, lines))
            self.assertEqual(" ".join(l for l in lines if l).replace(" ", ""), "".join(LOREM.split()))
            self.assertFalse(any(line != line.strip() or "  " in line for line in lines))
            self.assertEqual(lines.count(""), 1)

    def test_fill(self):
        self.assertEqual(fill("one two\n\nthree four", 8), "one two\n\nthree\nfour")
        self.assertEqual(fill(LOREM, 17), "\n".join(wrap(LOREM, 17)))


if __name__ == "__main__":
    unittest.main()
