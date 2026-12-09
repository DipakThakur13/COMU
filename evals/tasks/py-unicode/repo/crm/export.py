"""CSV export of customers for the sales team."""

import csv

NAME_LIMIT = 20


def export_customers(customers, path):
    with open(path, "w", newline="", encoding="ascii") as f:
        writer = csv.writer(f)
        writer.writerow(["id", "name", "email"])
        for c in customers:
            writer.writerow([c["id"], short_name(c["name"]), c["email"]])


def short_name(name, limit=NAME_LIMIT):
    data = name.encode("utf-8")
    if len(data) <= limit:
        return name
    return data[:limit].decode("utf-8", errors="ignore") + "…"
