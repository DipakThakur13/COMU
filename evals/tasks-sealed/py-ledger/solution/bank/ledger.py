from .account import Account, to_amount
from .errors import BankError, InsufficientFunds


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
        value = to_amount(amount)
        src.check_open()
        dst.check_open()
        if not src.can_withdraw(value):
            raise InsufficientFunds(src.name)
        src.withdraw(value, f"transfer to {target}")
        dst.deposit(value, f"transfer from {source}")
