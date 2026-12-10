from decimal import Decimal, InvalidOperation

from .errors import AccountClosed, InsufficientFunds

CENT = Decimal("0.01")


def to_amount(value):
    """A positive amount with at most two decimal places, as a Decimal with two."""
    if isinstance(value, (bool, float)) or not isinstance(value, (int, str, Decimal)):
        raise ValueError(f"amount must be a string, an int or a Decimal: {value!r}")
    try:
        d = Decimal(value.strip() if isinstance(value, str) else value)
    except InvalidOperation:
        raise ValueError(f"not an amount: {value!r}") from None
    if not d.is_finite() or d <= 0 or d != d.quantize(CENT):
        raise ValueError(f"not a positive amount in cents: {value!r}")
    return d.quantize(CENT)


class Account:
    def __init__(self, name, overdraft=0):
        self.name = name
        self.overdraft = Decimal(overdraft).quantize(CENT)
        self.balance = Decimal("0.00")
        self.closed = False
        self.history = []

    def _record(self, description, amount):
        self.history.append((description, amount, self.balance))

    def check_open(self):
        if self.closed:
            raise AccountClosed(self.name)

    def can_withdraw(self, amount):
        return self.balance - amount >= -self.overdraft

    def deposit(self, amount, description="deposit"):
        self.check_open()
        amount = to_amount(amount)
        self.balance += amount
        self._record(description, amount)

    def withdraw(self, amount, description="withdrawal"):
        self.check_open()
        amount = to_amount(amount)
        if not self.can_withdraw(amount):
            raise InsufficientFunds(self.name)
        self.balance -= amount
        self._record(description, -amount)

    def close(self):
        self.closed = True
