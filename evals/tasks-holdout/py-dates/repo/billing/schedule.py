from datetime import date


def add_months(d, n):
    """The same day of the month, n months later (n may be negative)."""
    month = d.month - 1 + n
    year = d.year + month // 12
    month = month % 12 + 1
    return date(year, month, d.day)


def billing_dates(start, count):
    """The first `count` billing dates of a monthly plan that started on `start`."""
    dates = [start]
    while len(dates) < count:
        dates.append(add_months(dates[-1], 1))
    return dates


def next_billing_date(start, today):
    """The first billing date on or after `today`."""
    d = start
    while d < today:
        d = add_months(d, 1)
    return d
