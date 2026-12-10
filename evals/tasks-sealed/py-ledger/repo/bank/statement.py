def statement(account):
    """The account's transactions, one per line, and its balance."""
    lines = [f"Statement for {account.name}"]
    for description, amount, balance in sorted(account.history, key=lambda h: h[1]):
        lines.append(f"{description:<24}{amount:>10.2f}{balance:>10.2f}")
    lines.append(f"{'balance':<24}{'':>10}{account.balance:>10.2f}")
    return "\n".join(lines)
