"""Splitting a command line into arguments."""


def split_args(line):
    """Splits a command line into arguments, honouring quotes."""
    args = []
    current = ""
    quote = None
    for ch in line:
        if quote:
            if ch == quote:
                quote = None
            else:
                current += ch
        elif ch in "'\"":
            quote = ch
        elif ch == " ":
            if current:
                args.append(current)
                current = ""
        else:
            current += ch
    if current:
        args.append(current)
    return args
