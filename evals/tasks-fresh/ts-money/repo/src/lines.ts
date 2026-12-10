import type { Line } from "./types.ts";
import { parseAmount } from "./money.ts";

export function lineTotal(line: Line): number {
  return line.qty * parseAmount(line.price);
}

export function subtotal(lines: Line[]): number {
  return lines.reduce((sum, line) => sum + lineTotal(line), 0);
}
