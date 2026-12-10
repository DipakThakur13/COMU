import unittest
from decimal import Decimal

from bank import AccountClosed, BankError, InsufficientFunds, Ledger, statement


class Hidden(unittest.TestCase):
    def setUp(self):
        self.ledger = Ledger()

    def test_whole_balance_and_overdraft_edge(self):
        a = self.ledger.open("ann")
        a.deposit("50.00")
        a.withdraw("50.00")
        self.assertEqual(a.balance, Decimal("0.00"))
        b = self.ledger.open("bob", overdraft=100)
        b.deposit("10")
        b.withdraw("110")
        self.assertEqual(b.balance, Decimal("-100.00"))

    def test_refused_withdrawal_changes_nothing(self):
        a = self.ledger.open("ann", overdraft=20)
        a.deposit("10")
        before = (a.balance, list(a.history))
        with self.assertRaises(InsufficientFunds):
            a.withdraw("30.01")
        self.assertEqual((a.balance, a.history), before)

    def test_exact_decimal_balances(self):
        a = self.ledger.open("ann")
        for _ in range(3):
            a.deposit("0.10")
        self.assertIsInstance(a.balance, Decimal)
        self.assertEqual(a.balance, Decimal("0.30"))
        self.assertEqual(str(a.balance), "0.30")
        a.deposit(5)
        a.deposit(Decimal("1.5"))
        self.assertEqual(str(a.balance), "6.80")

    def test_bad_amounts(self):
        a = self.ledger.open("ann")
        a.deposit("100")
        for bad in [0.1, "12.345", "0", "-5", 0, -1, "abc", None, Decimal("0.001"), "NaN", True]:
            with self.subTest(amount=bad):
                with self.assertRaises(ValueError):
                    a.deposit(bad)
                with self.assertRaises(ValueError):
                    a.withdraw(bad)
        self.assertEqual(a.balance, Decimal("100.00"))
        self.assertEqual(len(a.history), 1)

    def test_closed_accounts(self):
        a = self.ledger.open("ann")
        a.deposit("10")
        a.close()
        with self.assertRaises(AccountClosed):
            a.deposit("5")
        with self.assertRaises(AccountClosed):
            a.withdraw("5")
        self.assertEqual(a.balance, Decimal("10.00"))
        self.assertEqual(len(a.history), 1)

    def test_transfer_all_or_nothing(self):
        a = self.ledger.open("ann")
        b = self.ledger.open("bob")
        a.deposit("100")
        b.close()
        with self.assertRaises(AccountClosed):
            self.ledger.transfer("ann", "bob", "40")
        self.assertEqual(a.balance, Decimal("100.00"))
        self.assertEqual(len(a.history), 1)
        self.assertEqual(b.balance, Decimal("0.00"))
        c = self.ledger.open("cy")
        with self.assertRaises(InsufficientFunds):
            self.ledger.transfer("ann", "cy", "100.01")
        self.assertEqual((a.balance, c.balance, len(a.history), len(c.history)), (Decimal("100.00"), Decimal("0.00"), 1, 0))
        with self.assertRaises(BankError):
            self.ledger.transfer("ann", "nobody", "1")
        self.assertEqual(a.balance, Decimal("100.00"))

    def test_transfer(self):
        a = self.ledger.open("ann")
        b = self.ledger.open("bob")
        a.deposit("100")
        self.ledger.transfer("ann", "bob", "40.25")
        self.assertEqual((a.balance, b.balance), (Decimal("59.75"), Decimal("40.25")))
        self.assertEqual(a.history[-1][0], "transfer to bob")
        self.assertEqual(b.history[-1][0], "transfer from ann")

    def test_statement_in_order(self):
        a = self.ledger.open("ann", overdraft=50)
        a.deposit("100", "salary")
        a.withdraw("30.5", "rent")
        a.deposit("0.10", "interest")
        a.withdraw("80", "holiday")
        self.assertEqual(statement(a), "\n".join([
            "Statement for ann",
            "salary                      100.00    100.00",
            "rent                        -30.50     69.50",
            "interest                      0.10     69.60",
            "holiday                     -80.00    -10.40",
            "balance                               -10.40",
        ]))


if __name__ == "__main__":
    unittest.main()
