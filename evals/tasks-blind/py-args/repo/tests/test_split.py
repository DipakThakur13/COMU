import unittest

from shellish.split import split_args


class SplitTest(unittest.TestCase):
    def test_words(self):
        self.assertEqual(split_args("ls -la /tmp"), ["ls", "-la", "/tmp"])

    def test_quoted_word(self):
        self.assertEqual(split_args("echo 'hello world'"), ["echo", "hello world"])


if __name__ == "__main__":
    unittest.main()
