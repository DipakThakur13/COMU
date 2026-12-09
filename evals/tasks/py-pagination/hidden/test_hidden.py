import unittest

from shop.paging import page_count, paginate


class Hidden(unittest.TestCase):
    def test_page_count(self):
        self.assertEqual(page_count(25, 10), 3)
        self.assertEqual(page_count(30, 10), 3)
        self.assertEqual(page_count(1, 10), 1)
        self.assertEqual(page_count(0, 10), 0)

    def test_last_partial_page(self):
        r = paginate(list(range(25)), 3, 10)
        self.assertEqual(r["items"], [20, 21, 22, 23, 24])
        self.assertEqual(r["pages"], 3)
        self.assertFalse(r["has_next"])

    def test_has_next_before_last(self):
        self.assertTrue(paginate(list(range(25)), 2, 10)["has_next"])

    def test_out_of_range(self):
        with self.assertRaises(ValueError):
            paginate(list(range(25)), 4, 10)
        with self.assertRaises(ValueError):
            paginate(list(range(25)), 0, 10)

    def test_empty(self):
        self.assertEqual(paginate([], 1, 10)["items"], [])

    def test_bad_per_page(self):
        with self.assertRaises(ValueError):
            page_count(5, 0)
