const esc = c => c.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");

function segment(seg, guardDot) {
  let out = guardDot && !(seg.startsWith(".") || seg.startsWith("\\.")) ? "(?!\\.)" : "";
  for (let i = 0; i < seg.length; i++) {
    const c = seg[i];
    if (c === "\\" && i + 1 < seg.length) {
      out += esc(seg[++i]);
    } else if (c === "*") {
      out += "[^/]*";
    } else if (c === "?") {
      out += "[^/]";
    } else if (c === "[") {
      const close = seg.indexOf("]", i + 2);
      if (close < 0) {
        out += "\\[";
        continue;
      }
      let body = seg.slice(i + 1, close);
      const negate = body.startsWith("!");
      if (negate) body = body.slice(1);
      body = body.replace(/[\\\]^]/g, "\\$&");
      out += negate ? `[^/${body}]` : `[${body}]`;
      i = close;
    } else if (c === "{") {
      const close = seg.indexOf("}", i + 1);
      if (close < 0) {
        out += "\\{";
        continue;
      }
      out += "(?:" + seg.slice(i + 1, close).split(",").map(a => segment(a, false)).join("|") + ")";
      i = close;
    } else {
      out += esc(c);
    }
  }
  return out;
}

/** A regular expression for a glob pattern. */
export function globToRegExp(pattern) {
  const segs = pattern.split("/");
  let re = "^";
  segs.forEach((seg, i) => {
    const last = i === segs.length - 1;
    if (seg === "**") {
      re += last ? "(?:(?!\\.)[^/]+(?:/(?!\\.)[^/]+)*)?" : "(?:(?!\\.)[^/]+/)*";
    } else {
      re += segment(seg, true) + (last ? "" : "/");
    }
  });
  return new RegExp(re + "$");
}

/** Whether a path matches a glob pattern. */
export function matches(pattern, path) {
  return globToRegExp(pattern).test(path);
}
