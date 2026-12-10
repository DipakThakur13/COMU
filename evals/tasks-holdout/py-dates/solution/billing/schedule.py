import calendar
from datetime import date


def add_months(d, n):
    """The same day of the month, n months later (n may be negative), or that month's last day."""
    month = d.month - 1 + n
    year = d.year + month // 12
    month = month % 12 + 1
    last = calendar.monthrange(year, month)[1]
    return date(year, month, min(d.day, last))


def billing_dates(start, count):
    """The first `count` billing dates of a monthly plan that started on `start`."""
    return [add_months(start, i) for i in range(count)]


def next_billing_date(start, today):
    """The first billing date on or after `today`."""
    i = 0
    d = start
    while d < today:
        i += 1
        d = add_months(start, i)
    return d
