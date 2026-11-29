import type { Key } from "./keys.js";

/**
 * The prompt being written: text and a cursor, and the earlier prompts to step back through.
 *
 * Immutable: each key gives a new editor, so the screen is always drawn from one consistent value.
 * The cursor is an index into the string's code points, never into the middle of one.
 */
export interface Editor {
  text: string;
  /** In code points. */
  cursor: number;
  history: string[];
  /** Where Up/Down is in the history; history.length means the draft. */
  historyIndex: number;
  /** What was being written before stepping into the history. */
  draft: string;
}

export function emptyEditor(history: string[] = []): Editor {
  return { text: "", cursor: 0, history, historyIndex: history.length, draft: "" };
}

const chars = (s: string) => [...s];

export function insert(editor: Editor, text: string): Editor {
  const c = chars(editor.text);
  const added = chars(text);
  c.splice(editor.cursor, 0, ...added);
  return { ...editor, text: c.join(""), cursor: editor.cursor + added.length };
}

/** The editor after one key, or undefined when the key is not an editing key. */
export function edit(editor: Editor, key: Key): Editor | undefined {
  const c = chars(editor.text);
  const at = editor.cursor;
  switch (key.name) {
    case "char":
    case "paste":
      return insert(editor, key.text);
    case "newline":
      return insert(editor, "\n");
    case "backspace":
      if (at === 0) return editor;
      c.splice(at - 1, 1);
      return { ...editor, text: c.join(""), cursor: at - 1 };
    case "delete":
      if (at >= c.length) return editor;
      c.splice(at, 1);
      return { ...editor, text: c.join("") };
    case "left":
      return { ...editor, cursor: Math.max(0, at - 1) };
    case "right":
      return { ...editor, cursor: Math.min(c.length, at + 1) };
    case "home": {
      const start = c.lastIndexOf("\n", at - 1) + 1;
      return { ...editor, cursor: start };
    }
    case "end": {
      const next = c.indexOf("\n", at);
      return { ...editor, cursor: next === -1 ? c.length : next };
    }
    case "wordleft":
      return { ...editor, cursor: wordStart(c, at) };
    case "wordright": {
      let i = at;
      while (i < c.length && /\s/.test(c[i])) i++;
      while (i < c.length && !/\s/.test(c[i])) i++;
      return { ...editor, cursor: i };
    }
    case "deleteword": {
      const start = wordStart(c, at);
      c.splice(start, at - start);
      return { ...editor, text: c.join(""), cursor: start };
    }
    case "killback": {
      const start = c.lastIndexOf("\n", at - 1) + 1;
      c.splice(start, at - start);
      return { ...editor, text: c.join(""), cursor: start };
    }
    case "killline": {
      const next = c.indexOf("\n", at);
      c.splice(at, (next === -1 ? c.length : next) - at);
      return { ...editor, text: c.join("") };
    }
    case "up":
      return stepHistory(editor, -1);
    case "down":
      return stepHistory(editor, 1);
    default:
      return undefined;
  }
}

function wordStart(c: string[], at: number): number {
  let i = at;
  while (i > 0 && /\s/.test(c[i - 1])) i--;
  while (i > 0 && !/\s/.test(c[i - 1])) i--;
  return i;
}

/** Up and Down: through earlier prompts while the prompt is one line, otherwise between lines. */
function stepHistory(editor: Editor, direction: -1 | 1): Editor {
  if (editor.text.includes("\n")) return moveLine(editor, direction);
  const index = editor.historyIndex + direction;
  if (index < 0 || index > editor.history.length) return editor;
  const draft = editor.historyIndex === editor.history.length ? editor.text : editor.draft;
  const text = index === editor.history.length ? draft : editor.history[index];
  return { ...editor, text, cursor: chars(text).length, historyIndex: index, draft };
}

function moveLine(editor: Editor, direction: -1 | 1): Editor {
  const c = chars(editor.text);
  const lineStart = c.lastIndexOf("\n", editor.cursor - 1) + 1;
  const column = editor.cursor - lineStart;
  if (direction < 0) {
    if (lineStart === 0) return { ...editor, cursor: 0 };
    const prevStart = c.lastIndexOf("\n", lineStart - 2) + 1;
    return { ...editor, cursor: Math.min(prevStart + column, lineStart - 1) };
  }
  const nextBreak = c.indexOf("\n", editor.cursor);
  if (nextBreak === -1) return { ...editor, cursor: c.length };
  const after = c.indexOf("\n", nextBreak + 1);
  return { ...editor, cursor: Math.min(nextBreak + 1 + column, after === -1 ? c.length : after) };
}

/** The editor once its prompt is sent: empty, with the prompt at the end of the history. */
export function submitted(editor: Editor): Editor {
  const history = editor.text.trim() && editor.history[editor.history.length - 1] !== editor.text ? [...editor.history, editor.text].slice(-100) : editor.history;
  return emptyEditor(history);
}
