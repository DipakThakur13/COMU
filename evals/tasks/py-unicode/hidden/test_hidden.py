import csv, os, tempfile, unittest

from crm.export import export_customers, short_name


class Hidden(unittest.TestCase):
    def test_export_unicode_with_bom(self):
        path = os.path.join(tempfile.mkdtemp(), "out.csv")
        people = [
            {"id": 1, "name": "José Álvarez", "email": "j@x.io"},
            {"id": 2, "name": "李小龙", "email": "l@x.io"},
            {"id": 3, "name": "Zoë 🚀", "email": "z@x.io"},
        ]
        export_customers(people, path)
        raw = open(path, "rb").read()
        self.assertTrue(raw.startswith(b"\xef\xbb\xbf"), "no BOM")
        rows = list(csv.reader(open(path, encoding="utf-8-sig", newline="")))
        self.assertEqual(rows[0], ["id", "name", "email"])
        self.assertEqual([r[1] for r in rows[1:]], ["José Álvarez", "李小龙", "Zoë 🚀"])

    def test_short_name_counts_characters(self):
        self.assertEqual(short_name("Zoë" * 10), ("Zoë" * 10)[:20] + "…")
        self.assertEqual(short_name("é" * 20), "é" * 20)
        self.assertEqual(short_name("é" * 21), "é" * 20 + "…")
        self.assertEqual(short_name("Ann"), "Ann")
        self.assertEqual(short_name("x" * 25, limit=5), "xxxxx…")
