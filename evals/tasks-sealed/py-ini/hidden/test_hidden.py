import unittest

from conf.app import database_url
from conf.ini import IniError, load_ini


class Hidden(unittest.TestCase):
    def test_basic(self):
        self.assertEqual(load_ini("[a]\nx = 1\n[b]\ny=2\n"), {"a": {"x": "1"}, "b": {"y": "2"}})
        self.assertEqual(load_ini("[a]\n  spaced   =   out value  \n"), {"a": {"spaced": "out value"}})

    def test_key_case(self):
        self.assertEqual(load_ini("[Server]\nHost = x\nPORT = 1\n"), {"Server": {"host": "x", "port": "1"}})
        self.assertEqual(load_ini("[S]\na = 1\n[s]\na = 2\n"), {"S": {"a": "1"}, "s": {"a": "2"}})

    def test_separators(self):
        self.assertEqual(load_ini("[a]\nurl = http://x:80/y\nk: v = w\nempty =\n"), {"a": {"url": "http://x:80/y", "k": "v = w", "empty": ""}})

    def test_comments(self):
        text = "# top\n; also\n[a]\n  # indented comment\nx = 1 ; not a comment\ncolor = #fff\n"
        self.assertEqual(load_ini(text), {"a": {"x": "1 ; not a comment", "color": "#fff"}})

    def test_continuation(self):
        text = "[a]\ndesc = one\n  two\n\tthree\n\nafter = x\n"
        self.assertEqual(load_ini(text), {"a": {"desc": "one\ntwo\nthree", "after": "x"}})
        self.assertEqual(load_ini("[a]\n  x = 1\n"), {"a": {"x": "1"}})

    def test_errors_with_line_numbers(self):
        cases = [
            ("[a]\nx = 1\n[a]\n", r"^line 3: "),
            ("[a]\nx = 1\ny = 2\nX = 3\n", r"^line 4: "),
            ("x = 1\n[a]\n", r"^line 1: "),
            ("[a]\nx = 1\njust words\n", r"^line 3: "),
            ("[a]\n= 1\n", r"^line 2: "),
            ("[a]\n[broken\n", r"^line 2: "),
        ]
        for text, pattern in cases:
            with self.subTest(text=text):
                with self.assertRaisesRegex(IniError, pattern):
                    load_ini(text)

    def test_references(self):
        text = "\n".join([
            "[paths]",
            "root = /srv",
            "logs = ${root}/logs",
            "app = ${logs}/app",
            "[app]",
            "log = ${paths:app}/main.log",
            "price = $$5",
            "both = ${paths:root}$$${paths:root}",
        ])
        self.assertEqual(load_ini(text), {
            "paths": {"root": "/srv", "logs": "/srv/logs", "app": "/srv/logs/app"},
            "app": {"log": "/srv/logs/app/main.log", "price": "$5", "both": "/srv$/srv"},
        })

    def test_reference_errors(self):
        with self.assertRaisesRegex(IniError, r"\$\{db:host\}"):
            load_ini("[a]\nx = ${db:host}\n")
        with self.assertRaisesRegex(IniError, r"\$\{nope\}"):
            load_ini("[a]\nx = ${nope}\n")
        with self.assertRaisesRegex(IniError, r"cycle"):
            load_ini("[a]\nx = ${y}\ny = ${z}\nz = ${x}\n")
        with self.assertRaisesRegex(IniError, r"cycle"):
            load_ini("[a]\nx = ${x}\n")

    def test_database_url(self):
        text = "[database]\nUser = app\nhost = ${net:db}\nname = main\n[net]\ndb = 10.0.0.5\n"
        self.assertEqual(database_url(text), "postgres://app@10.0.0.5:5432/main")


if __name__ == "__main__":
    unittest.main()
