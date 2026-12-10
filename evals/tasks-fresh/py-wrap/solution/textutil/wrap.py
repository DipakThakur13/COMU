"""Word wrapping for plain-text emails."""


def _paragraphs(text):
    paragraph = []
    for line in text.split("\n"):
        if line.strip():
            paragraph.append(line)
        elif paragraph:
            yield " ".join(paragraph)
            paragraph = []
    if paragraph:
        yield " ".join(paragraph)


def _wrap_words(words, width):
    lines = []
    line = ""
    for word in words:
        while len(word) > width:
            if line:
                lines.append(line)
                line = ""
            lines.append(word[:width])
            word = word[width:]
        if not line:
            line = word
        elif len(line) + 1 + len(word) <= width:
            line = f"{line} {word}"
        else:
            lines.append(line)
            line = word
    if line:
        lines.append(line)
    return lines


def wrap(text, width):
    """Splits text into lines of at most `width` characters, breaking between words."""
    lines = []
    for paragraph in _paragraphs(text):
        if lines:
            lines.append("")
        lines.extend(_wrap_words(paragraph.split(), width))
    return lines


def fill(text, width):
    return "\n".join(wrap(text, width))
