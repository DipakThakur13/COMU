"""Word wrapping for plain-text emails."""


def wrap(text, width):
    """Splits text into lines of at most `width` characters, breaking between words."""
    lines = []
    line = ""
    for word in text.split(" "):
        if line and len(line) + 1 + len(word) > width:
            lines.append(line)
            line = word
        else:
            line = f"{line} {word}" if line else word
    if line:
        lines.append(line)
    return lines


def fill(text, width):
    return "\n".join(wrap(text, width))
