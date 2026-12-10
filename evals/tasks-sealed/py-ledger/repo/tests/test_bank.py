import unittest

from bank import Ledger


class BankTest(unittest.TestCase):
    def test_deposit_and_withdraw(self):
        ledger = Ledger()
        acct = ledger.open("ann")
        acct.deposit("20")
        acct.withdraw("5")
        self.assertEqual(float(acct.balance), 15.0)


if __name__ == "__main__":
    unittest.main()
