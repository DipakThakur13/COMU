"""A small CSV reader for the import tool.

It does not use the csv module because the import tool needs to report line numbers.
"""


class CSVError(ValueError):
    pass


def parse(text):
    """Parse CSV text into a list of rows, each a list of strings."""
    rows = []
    row = []
    field = []
    i = 0
    n = len(text)
    line = 1
    in_quotes = False
    quote_line = 0
    row_has_content = False
    while i < n:
        c = text[i]
        if in_quotes:
            if c == '"':
                if i + 1 < n and text[i + 1] == '"':
                    field.append('"')
                    i += 2
                    continue
                in_quotes = False
                i += 1
                continue
            if c == "\n":
                line += 1
            field.append(c)
            i += 1
            continue
        if c == '"' and not field:
            in_quotes = True
            quote_line = line
            row_has_content = True
            i += 1
            continue
        if c == ",":
            row.append("".join(field))
            field = []
            row_has_content = True
            i += 1
            continue
        if c == "\r" and i + 1 < n and text[i + 1] == "\n":
            i += 1
            continue
        if c == "\n":
            if row_has_content or field:
                row.append("".join(field))
                rows.append(row)
            row, field, row_has_content = [], [], False
            line += 1
            i += 1
            continue
        field.append(c)
        i += 1
    if in_quotes:
        raise CSVError(f"unterminated quoted field starting on line {quote_line}")
    if row_has_content or field:
        row.append("".join(field))
        rows.append(row)
    return rows
