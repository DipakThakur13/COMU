import os
import re
import unittest

from csvlite.parser import CSVError, parse


class Hidden(unittest.TestCase):
    def test_plain(self):
        self.assertEqual(parse("a,b,c\n1,2,3\n"), [["a", "b", "c"], ["1", "2", "3"]])
        self.assertEqual(parse("a,b\n1,2"), [["a", "b"], ["1", "2"]])

    def test_quoted_comma(self):
        self.assertEqual(parse('name,city\n"Smith, Jo","Paris, FR"\n'), [["name", "city"], ["Smith, Jo", "Paris, FR"]])

    def test_doubled_quote(self):
        self.assertEqual(parse('a,"say ""hi""",c\n'), [["a", 'say "hi"', "c"]])
        self.assertEqual(parse('""""\n'), [['"']])

    def test_line_break_in_quotes(self):
        self.assertEqual(parse('id,note\n1,"line one\nline two"\n2,x\n'), [["id", "note"], ["1", "line one\nline two"], ["2", "x"]])

    def test_crlf(self):
        self.assertEqual(parse("a,b\r\n1,2\r\n"), [["a", "b"], ["1", "2"]])
        self.assertEqual(parse('a,"x\r\ny"\r\n'), [["a", "x\r\ny"]])

    def test_empty_fields(self):
        self.assertEqual(parse("a,,b\n"), [["a", "", "b"]])
        self.assertEqual(parse(",\n"), [["", ""]])
        self.assertEqual(parse('a,""\n'), [["a", ""]])

    def test_blank_lines_skipped(self):
        self.assertEqual(parse("a,b\n\n1,2\n\n"), [["a", "b"], ["1", "2"]])
        self.assertEqual(parse(""), [])

    def test_whitespace_kept(self):
        self.assertEqual(parse(" a , b \n"), [[" a ", " b "]])

    def test_unterminated_quote_names_its_line(self):
        text = 'id,note\n1,"two\nlines"\n2,ok\n3,"never closed\n4,x\n'
        with self.assertRaises(CSVError) as cm:
            parse(text)
        self.assertTrue(issubclass(CSVError, ValueError))
        self.assertRegex(str(cm.exception), r"\bline 5\b")

    def test_unterminated_quote_on_first_line(self):
        with self.assertRaises(CSVError) as cm:
            parse('"abc')
        self.assertRegex(str(cm.exception), r"\bline 1\b")

    def test_does_not_use_csv_module(self):
        here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        src = open(os.path.join(here, "csvlite", "parser.py"), encoding="utf-8").read()
        self.assertIsNone(re.search(r"^\s*(import\s+csv\b|from\s+csv\s+import)", src, re.M))


if __name__ == "__main__":
    unittest.main()
