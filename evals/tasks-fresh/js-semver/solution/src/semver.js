// Versions as the package index writes them, per Semantic Versioning 2.0.

const ID = "[0-9A-Za-z-]+";
const VERSION = new RegExp(`^(0|[1-9]\\d*)\\.(0|[1-9]\\d*)\\.(0|[1-9]\\d*)(?:-(${ID}(?:\\.${ID})*))?(?:\\+(${ID}(?:\\.${ID})*))?$`);

function parse(version) {
  const m = VERSION.exec(String(version));
  if (!m) throw new Error(`invalid version: ${version}`);
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    prerelease: m[4] ? m[4].split(".").map(id => (/^\d+$/.test(id) ? Number(id) : id)) : []
  };
}

function compareIds(a, b) {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (i >= a.length) return -1;
    if (i >= b.length) return 1;
    const x = a[i];
    const y = b[i];
    if (x === y) continue;
    const xn = typeof x === "number";
    const yn = typeof y === "number";
    if (xn && yn) return x < y ? -1 : 1;
    if (xn) return -1;
    if (yn) return 1;
    return x < y ? -1 : 1;
  }
  return 0;
}

function compareParsed(x, y) {
  for (const key of ["major", "minor", "patch"]) {
    if (x[key] !== y[key]) return x[key] < y[key] ? -1 : 1;
  }
  if (x.prerelease.length === 0 && y.prerelease.length === 0) return 0;
  if (x.prerelease.length === 0) return 1;
  if (y.prerelease.length === 0) return -1;
  return compareIds(x.prerelease, y.prerelease);
}

// -1 if a comes before b, 1 if after, 0 if they are the same version.
export function compare(a, b) {
  return compareParsed(parse(a), parse(b));
}

function comparators(set) {
  const out = [];
  for (const token of set.trim().split(/\s+/).filter(Boolean)) {
    let m;
    if ((m = /^\^(.+)$/.exec(token))) {
      const v = parse(m[1]);
      const upper = v.major > 0 ? `${v.major + 1}.0.0` : v.minor > 0 ? `0.${v.minor + 1}.0` : `0.0.${v.patch + 1}`;
      out.push([">=", v], ["<", parse(upper)]);
    } else if ((m = /^~(.+)$/.exec(token))) {
      const v = parse(m[1]);
      out.push([">=", v], ["<", parse(`${v.major}.${v.minor + 1}.0`)]);
    } else {
      m = /^(>=|<=|>|<|=)?(.+)$/.exec(token);
      out.push([m[1] || "=", parse(m[2])]);
    }
  }
  return out;
}

function holds(op, v, c) {
  const r = compareParsed(v, c);
  if (op === ">=") return r >= 0;
  if (op === ">") return r > 0;
  if (op === "<=") return r <= 0;
  if (op === "<") return r < 0;
  return r === 0;
}

export function satisfies(version, range) {
  const v = parse(version);
  return range.split("||").some(set => {
    const cs = comparators(set);
    if (cs.length === 0 || !cs.every(([op, c]) => holds(op, v, c))) return false;
    if (v.prerelease.length === 0) return true;
    return cs.some(([, c]) => c.prerelease.length > 0 && c.major === v.major && c.minor === v.minor && c.patch === v.patch);
  });
}
