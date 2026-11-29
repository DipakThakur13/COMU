/**
 * Text as a terminal lays it out: in columns, not characters.
 *
 * A line of the screen may hold colour codes, which take no columns, and characters that take two
 * (CJK, most emoji) or none (combining marks, variation selectors, zero-width joiners). Everything
 * the full-screen interface measures, cuts or wraps goes through here, so no line it draws is ever
 * wider than the terminal: a line one column too wide wraps, and every line below it is then drawn
 * one row lower than the interface thinks.
 */

const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g;

export function stripAnsi(text: string): string {
  return text.replace(ANSI, "");
}

/** Columns one code point takes. */
export function charWidth(cp: number): number {
  if (cp === 0) return 0;
  if (cp < 32 || (cp >= 0x7f && cp < 0xa0)) return 0;
  // Combining marks, zero-width characters, variation selectors.
  if (
    (cp >= 0x0300 && cp <= 0x036f) ||
    (cp >= 0x1ab0 && cp <= 0x1aff) ||
    (cp >= 0x1dc0 && cp <= 0x1dff) ||
    (cp >= 0x20d0 && cp <= 0x20ff) ||
    (cp >= 0xfe20 && cp <= 0xfe2f) ||
    (cp >= 0xfe00 && cp <= 0xfe0f) ||
    cp === 0x200b ||
    cp === 0x200c ||
    cp === 0x200d ||
    cp === 0x2060 ||
    (cp >= 0xe0100 && cp <= 0xe01ef)
  ) {
    return 0;
  }
  // East Asian wide and fullwidth, and the emoji planes.
  if (
    (cp >= 0x1100 && cp <= 0x115f) ||
    (cp >= 0x2e80 && cp <= 0x303e) ||
    (cp >= 0x3041 && cp <= 0x33ff) ||
    (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0x4e00 && cp <= 0x9fff) ||
    (cp >= 0xa000 && cp <= 0xa4cf) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe30 && cp <= 0xfe4f) ||
    (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x1f300 && cp <= 0x1f64f) ||
    (cp >= 0x1f900 && cp <= 0x1f9ff) ||
    (cp >= 0x1f680 && cp <= 0x1f6ff) ||
    (cp >= 0x20000 && cp <= 0x3fffd)
  ) {
    return 2;
  }
  return 1;
}

/** Columns a string takes on screen, colour codes excluded. */
export function visibleWidth(text: string): number {
  let width = 0;
  for (const ch of stripAnsi(text)) width += charWidth(ch.codePointAt(0)!);
  return width;
}

/**
 * The string cut to at most `width` columns, colour codes kept and closed. A cut string ends with
 * `ellipsis` when there is room for it.
 */
export function truncate(text: string, width: number, ellipsis = "…"): string {
  if (width <= 0) return "";
  if (visibleWidth(text) <= width) return text;
  const room = width - visibleWidth(ellipsis);
  let out = "";
  let used = 0;
  let coloured = false;
  let i = 0;
  while (i < text.length) {
    ANSI.lastIndex = i;
    const match = ANSI.exec(text);
    if (match && match.index === i) {
      out += match[0];
      coloured = match[0] !== "\u001b[0m";
      i += match[0].length;
      continue;
    }
    const cp = text.codePointAt(i)!;
    const ch = String.fromCodePoint(cp);
    const w = charWidth(cp);
    if (used + w > room) break;
    out += ch;
    used += w;
    i += ch.length;
  }
  return `${out}${room >= 0 ? ellipsis : ""}${coloured ? "\u001b[0m" : ""}`;
}

/** The string padded with spaces to exactly `width` columns (cut first if longer). */
export function fit(text: string, width: number): string {
  const cut = truncate(text, width);
  return cut + " ".repeat(Math.max(0, width - visibleWidth(cut)));
}

/**
 * Plain text broken into lines of at most `width` columns: at spaces where it can be, inside a word
 * where a word is longer than a line. Line breaks in the text are kept; tabs become two spaces.
 * The text must not carry colour codes: colour is applied to the lines afterwards.
 */
export function wrap(text: string, width: number): string[] {
  const max = Math.max(1, width);
  const out: string[] = [];
  for (const paragraph of text.replace(/\t/g, "  ").split("\n")) {
    if (paragraph === "") {
      out.push("");
      continue;
    }
    let line = "";
    let lineWidth = 0;
    // Words keep their leading spaces, so indentation survives the first line.
    for (const token of paragraph.match(/\s*\S+|\s+$/g) ?? [paragraph]) {
      const tokenWidth = visibleWidth(token);
      if (lineWidth + tokenWidth <= max) {
        line += token;
        lineWidth += tokenWidth;
        continue;
      }
      const word = line === "" ? token : token.trimStart();
      if (line !== "") {
        out.push(line.trimEnd());
        line = "";
        lineWidth = 0;
      }
      // A word longer than a line is broken where the line ends.
      for (const ch of word) {
        const w = charWidth(ch.codePointAt(0)!);
        if (lineWidth + w > max) {
          out.push(line);
          line = "";
          lineWidth = 0;
        }
        line += ch;
        lineWidth += w;
      }
    }
    out.push(line.trimEnd());
  }
  return out;
}
