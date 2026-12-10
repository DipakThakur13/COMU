"""A small CSV reader for the import tool.

It does not use the csv module because the import tool needs to report line numbers.
"""


def parse(text):
    """Parse CSV text into a list of rows, each a list of strings."""
    rows = []
    for line in text.split("\n"):
        if line == "":
            continue
        rows.append(line.split(","))
    return rows
