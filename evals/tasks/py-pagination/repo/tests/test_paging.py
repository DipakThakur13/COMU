import unittest

from shop.paging import paginate


class PagingTest(unittest.TestCase):
    def test_second_of_three_full_pages(self):
        result = paginate(list(range(30)), 2, 10)
        self.assertEqual(result["items"], list(range(10, 20)))
        self.assertTrue(result["has_next"])


if __name__ == "__main__":
    unittest.main()
