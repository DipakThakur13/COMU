from . import totals


def daily_report(orders):
    """Total revenue across orders (each order is a list of lines)."""
    return round(sum(totals.compute_order_total(o) for o in orders), 2)
