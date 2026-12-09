import unittest

from billing import compute_order_total
from billing.invoice import render_invoice
from billing.report import daily_report


class TotalsTest(unittest.TestCase):
    def test_compute_order_total(self):
        self.assertEqual(compute_order_total([{"qty": 2, "price": 1.5}]), 3.0)

    def test_tax(self):
        self.assertEqual(compute_order_total([{"qty": 1, "price": 10}], 0.2), 12.0)

    def test_invoice(self):
        self.assertIn("Total: 3.00", render_invoice("Ann", [{"qty": 2, "price": 1.5, "name": "pen"}]))

    def test_report(self):
        self.assertEqual(daily_report([[{"qty": 1, "price": 2}], [{"qty": 3, "price": 1}]]), 5.0)
