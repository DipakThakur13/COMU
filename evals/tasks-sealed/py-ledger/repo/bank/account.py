from .errors import AccountClosed, InsufficientFunds


class Account:
    def __init__(self, name, overdraft=0):
        self.name = name
        self.overdraft = overdraft
        self.balance = 0.0
        self.closed = False
        self.history = []

    def _record(self, description, amount):
        self.history.append((description, amount, self.balance))

    def deposit(self, amount, description="deposit"):
        amount = float(amount)
        self.balance += amount
        self._record(description, amount)

    def withdraw(self, amount, description="withdrawal"):
        if self.closed:
            raise AccountClosed(self.name)
        amount = float(amount)
        if self.balance - amount <= -self.overdraft:
            raise InsufficientFunds(self.name)
        self.balance -= amount
        self._record(description, -amount)

    def close(self):
        self.closed = True
