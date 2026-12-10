def statement(account):
    """The account's transactions, one per line in the order they happened, and its balance."""
    lines = [f"Statement for {account.name}"]
    for description, amount, balance in account.history:
        lines.append(f"{description:<24}{amount:>10.2f}{balance:>10.2f}")
    lines.append(f"{'balance':<24}{'':>10}{account.balance:>10.2f}")
    return "\n".join(lines)
