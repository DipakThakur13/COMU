import csv

NAME_LIMIT = 20


def export_customers(customers, path):
    with open(path, "w", newline="", encoding="utf-8-sig") as f:
        writer = csv.writer(f)
        writer.writerow(["id", "name", "email"])
        for c in customers:
            writer.writerow([c["id"], short_name(c["name"]), c["email"]])


def short_name(name, limit=NAME_LIMIT):
    return name if len(name) <= limit else name[:limit] + "…"
