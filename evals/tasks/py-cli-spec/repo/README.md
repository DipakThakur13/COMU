# wordfreq

Count the most frequent words in text files.

```
python3 wordfreq.py [--top N] [--min-length L] [--ignore-case] [--stopwords FILE] FILE [FILE ...]
```

- Words are maximal runs of letters, digits and apostrophes (`[A-Za-z0-9']+`). Apostrophes at
  the start or end of a word are stripped (`'hello'` is `hello`); a word that is empty after
  stripping is skipped.
- `--ignore-case`: count case-insensitively and report words in lowercase.
- `--min-length L` (default 1): ignore words shorter than L characters.
- `--stopwords FILE`: a file with one word per line; those words are ignored (compared
  case-insensitively when `--ignore-case` is given, exactly otherwise). Blank lines and lines
  starting with `#` in that file are ignored.
- `--top N` (default 10): print the N most frequent words.
- Output: one line per word, `<count>` then a tab then `<word>`, sorted by count (highest
  first), then by word (alphabetically).
- Several files are counted together.
- If a file cannot be read, print `wordfreq: cannot read <path>` to stderr, print nothing to
  stdout, and exit with status 2.
- When no words are found, print nothing and exit 0.
