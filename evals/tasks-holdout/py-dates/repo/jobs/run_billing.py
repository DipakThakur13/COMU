"""Prints the next year of billing dates for each customer."""
import sys
from datetime import date

from billing.schedule import billing_dates

CUSTOMERS = [
    ("acme", date(2024, 1, 15)),
    ("globex", date(2024, 1, 31)),
]

if __name__ == "__main__":
    for name, signup in CUSTOMERS:
        for d in billing_dates(signup, 12):
            print(name, d.isoformat())
    sys.exit(0)
