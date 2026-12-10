// Versions as the package index writes them: "1.2.3".

function parse(version) {
  const parts = String(version).split(".");
  const numbers = parts.map(Number);
  if (parts.length !== 3 || numbers.some(n => !Number.isInteger(n) || n < 0)) throw new Error(`invalid version: ${version}`);
  return numbers;
}

// -1 if a comes before b, 1 if after, 0 if they are the same version.
export function compare(a, b) {
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < 3; i++) {
    if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  }
  return 0;
}
