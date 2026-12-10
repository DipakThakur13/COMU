from .account import Account
from .errors import BankError


class Ledger:
    def __init__(self):
        self.accounts = {}

    def open(self, name, overdraft=0):
        if name in self.accounts:
            raise BankError(f"account {name} exists")
        self.accounts[name] = Account(name, overdraft)
        return self.accounts[name]

    def get(self, name):
        try:
            return self.accounts[name]
        except KeyError:
            raise BankError(f"no account {name}") from None

    def transfer(self, source, target, amount):
        src = self.get(source)
        dst = self.get(target)
        src.withdraw(amount, f"transfer to {target}")
        dst.deposit(amount, f"transfer from {source}")
