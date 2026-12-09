import os, subprocess, sys, tempfile, unittest

HERE = os.getcwd()


def run(*args):
    p = subprocess.run([sys.executable, os.path.join(HERE, "wordfreq.py"), *args], capture_output=True, text=True, cwd=HERE)
    return p.returncode, p.stdout, p.stderr


class Hidden(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()

    def write(self, name, text):
        path = os.path.join(self.dir, name)
        with open(path, "w") as f:
            f.write(text)
        return path

    def test_basic_order(self):
        f = self.write("a.txt", "b a c a b a zeta")
        code, out, _ = run(f)
        self.assertEqual(code, 0)
        self.assertEqual(out, "3\ta\n2\tb\n1\tc\n1\tzeta\n")

    def test_top_and_case(self):
        f = self.write("a.txt", "The the the THE cat Cat dog")
        self.assertEqual(run("--top", "1", f)[1], "2\tthe\n")
        self.assertEqual(run("--ignore-case", "--top", "2", f)[1], "4\tthe\n2\tcat\n")

    def test_apostrophes_and_digits(self):
        f = self.write("a.txt", "'hello' don't don't 42 42 42 ' ''")
        self.assertEqual(run(f)[1], "3\t42\n2\tdon't\n1\thello\n")

    def test_min_length_and_stopwords(self):
        f = self.write("a.txt", "a an the cat cat cat dog dog The")
        s = self.write("stop.txt", "# common words\n\nthe\n")
        self.assertEqual(run("--min-length", "3", "--stopwords", s, f)[1], "3\tcat\n2\tdog\n1\tThe\n")
        self.assertEqual(run("--min-length", "3", "--stopwords", s, "--ignore-case", f)[1], "3\tcat\n2\tdog\n")

    def test_multiple_files(self):
        a = self.write("a.txt", "x y")
        b = self.write("b.txt", "y z")
        self.assertEqual(run(a, b)[1], "2\ty\n1\tx\n1\tz\n")

    def test_default_top_is_ten(self):
        f = self.write("a.txt", " ".join(f"w{i:02d}" for i in range(15)))
        self.assertEqual(len(run(f)[1].splitlines()), 10)

    def test_missing_file(self):
        code, out, err = run(os.path.join(self.dir, "nope.txt"))
        self.assertEqual(code, 2)
        self.assertEqual(out, "")
        self.assertIn("wordfreq: cannot read", err)

    def test_no_words(self):
        f = self.write("a.txt", "  ...  !!! ")
        code, out, _ = run(f)
        self.assertEqual((code, out), (0, ""))
