def compute_order_total(lines, tax_rate=0.0):
    """Sum of quantity * unit price over order lines, plus tax, rounded to cents."""
    subtotal = sum(line["qty"] * line["price"] for line in lines)
    return round(subtotal * (1 + tax_rate), 2)
