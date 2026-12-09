from billing.totals import compute_order_total as order_total


def render_invoice(customer, lines, tax_rate=0.0):
    total = order_total(lines, tax_rate)
    rows = [f"{l['qty']} x {l['name']}" for l in lines]
    return f"Invoice for {customer}\n" + "\n".join(rows) + f"\nTotal: {total:.2f}"
