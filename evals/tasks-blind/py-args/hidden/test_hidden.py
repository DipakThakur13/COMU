import unittest

from shellish.split import join_args, split_args
from shellish.aliases import load_aliases


class Hidden(unittest.TestCase):
    def test_old_behaviour(self):
        self.assertEqual(split_args("ls -la /tmp"), ["ls", "-la", "/tmp"])
        self.assertEqual(split_args("echo 'hello world'"), ["echo", "hello world"])
        self.assertEqual(split_args(""), [])
        self.assertEqual(split_args("   "), [])

    def test_empty_quotes_are_arguments(self):
        self.assertEqual(split_args('a "" b'), ["a", "", "b"])
        self.assertEqual(split_args("''"), [""])
        self.assertEqual(split_args("x '' \"\""), ["x", "", ""])
        self.assertEqual(split_args('a""'), ["a"])
        self.assertEqual(split_args("''b"), ["b"])

    def test_quotes_mid_word(self):
        self.assertEqual(split_args('--name="John Smith" -v'), ["--name=John Smith", "-v"])
        self.assertEqual(split_args("x'y z'\"w\"v"), ["xy zwv"])

    def test_any_whitespace_separates(self):
        self.assertEqual(split_args("a\tb\nc  \t d\n"), ["a", "b", "c", "d"])
        self.assertEqual(split_args("\n\ta"), ["a"])

    def test_backslash_outside_quotes(self):
        self.assertEqual(split_args(r"a\ b c"), ["a b", "c"])
        self.assertEqual(split_args(r"\"x\""), ['"x"'])
        self.assertEqual(split_args(r"\\"), ["\\"])
        self.assertEqual(split_args(r"\'"), ["'"])
        self.assertEqual(split_args("ab\\\ncd ef"), ["abcd", "ef"])
        self.assertEqual(split_args("a \\\n b"), ["a", "b"])

    def test_backslash_in_double_quotes(self):
        self.assertEqual(split_args(r'"a\"b"'), ['a"b'])
        self.assertEqual(split_args(r'"\$HOME \\ \`x\`"'), ["$HOME \\ `x`"])
        self.assertEqual(split_args(r'"a\nb\ c"'), [r"a\nb\ c"])

    def test_backslash_in_single_quotes(self):
        self.assertEqual(split_args(r"'a\b\'"), [r"a\b" + "\\"])
        self.assertEqual(split_args("'a\"b'"), ['a"b'])

    def test_unclosed_quote(self):
        with self.assertRaisesRegex(ValueError, r"^unclosed quote at 3$"):
            split_args('ab "cd')
        with self.assertRaisesRegex(ValueError, r"^unclosed quote at 2$"):
            split_args("a 'b")
        with self.assertRaisesRegex(ValueError, r"^unclosed quote at 0$"):
            split_args("\"a'")
        with self.assertRaisesRegex(ValueError, r"^unclosed quote at 4$"):
            split_args("'x' \"y\\\"")

    def test_trailing_backslash(self):
        with self.assertRaisesRegex(ValueError, r"^trailing backslash$"):
            split_args("abc\\")
        with self.assertRaisesRegex(ValueError, r"^trailing backslash$"):
            split_args("a b \\")

    def test_join_args(self):
        self.assertEqual(join_args(["ls", "-la", "/tmp/x_y.txt", "a=b,c:d@e%f+g"]), "ls -la /tmp/x_y.txt a=b,c:d@e%f+g")
        self.assertEqual(join_args(["my file", "", "it's", "x;y", "$HOME", "naïve"]), "'my file' '' 'it'\\''s' 'x;y' '$HOME' 'naïve'")
        self.assertEqual(join_args([]), "")

    def test_round_trip(self):
        cases = [
            ["a", "b c", ""],
            ["it's", '"quoted"', "back\\slash", "tab\there", "new\nline"],
            ["'", "''", "\\", "$", "`", "*", "#x", "~"],
            ["--name=John Smith", "-v"],
        ]
        for args in cases:
            with self.subTest(args=args):
                self.assertEqual(split_args(join_args(args)), args)

    def test_aliases_still_load(self):
        self.assertEqual(load_aliases("ll = ls -la\n# c\ngo = cd 'my dir'\n"), {"ll": ["ls", "-la"], "go": ["cd", "my dir"]})


if __name__ == "__main__":
    unittest.main()
