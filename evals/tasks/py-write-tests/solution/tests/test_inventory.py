import unittest

from inventory import Inventory, OutOfStock


class InventoryTest(unittest.TestCase):
    def setUp(self):
        self.inv = Inventory()

    def test_add_accumulates(self):
        self.inv.add("a", 2)
        self.inv.add("a", 3)
        self.assertEqual(self.inv.count("a"), 5)

    def test_add_rejects_zero_and_negative(self):
        for qty in (0, -1):
            with self.assertRaises(ValueError):
                self.inv.add("a", qty)
        self.assertEqual(self.inv.skus(), [])

    def test_remove_partial_and_all(self):
        self.inv.add("a", 5)
        self.inv.remove("a", 2)
        self.assertEqual(self.inv.count("a"), 3)
        self.inv.remove("a", 3)
        self.assertEqual(self.inv.count("a"), 0)
        self.assertEqual(self.inv.skus(), [])

    def test_remove_errors(self):
        self.inv.add("a", 2)
        with self.assertRaises(OutOfStock):
            self.inv.remove("a", 3)
        with self.assertRaises(OutOfStock):
            self.inv.remove("b", 1)
        with self.assertRaises(ValueError):
            self.inv.remove("a", 0)

    def test_count_unknown(self):
        self.assertEqual(self.inv.count("zzz"), 0)

    def test_low_stock_inclusive(self):
        self.inv.add("b", 3)
        self.inv.add("a", 1)
        self.inv.add("c", 10)
        self.assertEqual(self.inv.low_stock(3), ["a", "b"])

    def test_total_units(self):
        self.inv.add("a", 2)
        self.inv.add("b", 3)
        self.assertEqual(self.inv.total_units(), 5)
