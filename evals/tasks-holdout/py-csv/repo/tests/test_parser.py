import unittest

from csvlite import parse


class ParseTest(unittest.TestCase):
    def test_simple_rows(self):
        self.assertEqual(parse("a,b,c\n1,2,3\n"), [["a", "b", "c"], ["1", "2", "3"]])

    def test_no_final_newline(self):
        self.assertEqual(parse("a,b\n1,2"), [["a", "b"], ["1", "2"]])


if __name__ == "__main__":
    unittest.main()
