const ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const FILTERS = { upper: s => s.toUpperCase(), lower: s => s.toLowerCase(), trim: s => s.trim() };
const TOKEN = /\\\{\{|\{\{\{\s*([^{}]*?)\s*\}\}\}|\{\{\s*([^{}]*?)\s*\}\}/g;

function lookup(data, path) {
  let value = data;
  for (const part of path.split(".")) {
    if (value === null || value === undefined) return undefined;
    value = value[part];
  }
  return value;
}

function text(expr, data) {
  const [path, ...filters] = expr.split("|").map(s => s.trim());
  const value = lookup(data, path);
  let out = value === undefined || value === null ? "" : String(value);
  for (const name of filters) {
    const filter = FILTERS[name];
    if (!filter) throw new Error(`unknown filter: ${name}`);
    out = filter(out);
  }
  return out;
}

/** Fills `{{ name }}` placeholders in a template from `data`. */
export function render(template, data) {
  return template.replace(TOKEN, (match, raw, escaped) => {
    if (match === "\\{{") return "{{";
    if (raw !== undefined) return text(raw, data);
    return text(escaped, data).replace(/[&<>"']/g, c => ESCAPES[c]);
  });
}
