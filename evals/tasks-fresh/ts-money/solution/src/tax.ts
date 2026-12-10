import type { Line } from "./types.ts";
import { subtotal } from "./lines.ts";
import { parseRate } from "./money.ts";

/** Tax on the lines' subtotal at `ratePercent` percent, in cents, rounded once, halves away from zero. */
export function taxOn(lines: Line[], ratePercent: string): number {
  const n = subtotal(lines) * parseRate(ratePercent);
  const d = 100_000;
  const sign = n < 0 ? -1 : 1;
  return sign * Math.floor((2 * Math.abs(n) + d) / (2 * d));
}
