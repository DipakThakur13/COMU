/**
 * What a key press sent, from the bytes a terminal in raw mode delivers.
 *
 * One read can hold several keys (typing fast, a repeat) or one key split across reads is not a
 * concern at these sizes, so a chunk is decoded whole. Pasted text arrives between bracketed-paste
 * markers and is one `paste` key, so a pasted newline never sends the message.
 */

export type Key =
  | { name: "char"; text: string }
  | { name: "paste"; text: string }
  | {
      name:
        | "enter"
        | "newline"
        | "backspace"
        | "delete"
        | "left"
        | "right"
        | "up"
        | "down"
        | "home"
        | "end"
        | "pageup"
        | "pagedown"
        | "wordleft"
        | "wordright"
        | "deleteword"
        | "killline"
        | "killback"
        | "tab"
        | "backtab"
        | "escape"
        | "ctrl-c"
        | "ctrl-d"
        | "ctrl-l";
    };

const PASTE_START = "\u001b[200~";
const PASTE_END = "\u001b[201~";

const SEQUENCES: Array<[string, Key["name"]]> = [
  ["\u001b[1;5D", "wordleft"],
  ["\u001b[1;5C", "wordright"],
  ["\u001b[1;3D", "wordleft"],
  ["\u001b[1;3C", "wordright"],
  ["\u001bb", "wordleft"],
  ["\u001bf", "wordright"],
  ["\u001b[1;2A", "pageup"],
  ["\u001b[1;2B", "pagedown"],
  ["\u001b[A", "up"],
  ["\u001b[B", "down"],
  ["\u001b[C", "right"],
  ["\u001b[D", "left"],
  ["\u001bOA", "up"],
  ["\u001bOB", "down"],
  ["\u001bOC", "right"],
  ["\u001bOD", "left"],
  ["\u001b[H", "home"],
  ["\u001b[F", "end"],
  ["\u001bOH", "home"],
  ["\u001bOF", "end"],
  ["\u001b[1~", "home"],
  ["\u001b[4~", "end"],
  ["\u001b[7~", "home"],
  ["\u001b[8~", "end"],
  ["\u001b[3~", "delete"],
  ["\u001b[5~", "pageup"],
  ["\u001b[6~", "pagedown"],
  ["\u001b[Z", "backtab"],
  ["\u001b\r", "newline"],
  ["\u001b\n", "newline"],
  ["\u001b\u007f", "deleteword"]
];

export function decodeKeys(input: string): Key[] {
  const keys: Key[] = [];
  let i = 0;
  let text = "";
  const flush = () => {
    if (text) keys.push({ name: "char", text });
    text = "";
  };
  while (i < input.length) {
    if (input.startsWith(PASTE_START, i)) {
      flush();
      const end = input.indexOf(PASTE_END, i + PASTE_START.length);
      const body = input.slice(i + PASTE_START.length, end === -1 ? undefined : end);
      keys.push({ name: "paste", text: body.replace(/\r\n?/g, "\n") });
      i = end === -1 ? input.length : end + PASTE_END.length;
      continue;
    }
    const ch = input[i];
    if (ch === "\u001b") {
      const match = SEQUENCES.find(([seq]) => input.startsWith(seq, i));
      flush();
      if (match) {
        keys.push({ name: match[1] } as Key);
        i += match[0].length;
        continue;
      }
      // An escape sequence we do not know is skipped whole, not typed as text.
      const unknown = /^\u001b(\[[0-9;?]*[ -/]*[@-~]|O.)/.exec(input.slice(i));
      if (unknown) {
        i += unknown[0].length;
        continue;
      }
      keys.push({ name: "escape" });
      i += 1;
      continue;
    }
    const code = ch.charCodeAt(0);
    const control: Partial<Record<number, Key["name"]>> = {
      13: "enter",
      10: "newline",
      127: "backspace",
      8: "backspace",
      9: "tab",
      3: "ctrl-c",
      4: "ctrl-d",
      12: "ctrl-l",
      1: "home",
      5: "end",
      21: "killback",
      11: "killline",
      23: "deleteword",
      2: "left",
      6: "right",
      16: "up",
      14: "down"
    };
    if (control[code]) {
      flush();
      keys.push({ name: control[code]! } as Key);
      i += 1;
      continue;
    }
    if (code < 32) {
      i += 1;
      continue;
    }
    const cp = input.codePointAt(i)!;
    text += String.fromCodePoint(cp);
    i += cp > 0xffff ? 2 : 1;
  }
  flush();
  return keys;
}
