import type { Line } from "./types.ts";
import { lineTotal } from "./lines.ts";

/** Tax on the lines at `ratePercent` percent, in the same unit as the amounts. */
export function taxOn(lines: Line[], ratePercent: string): number {
  const rate = parseFloat(ratePercent);
  return lines.reduce((sum, line) => sum + Math.round(lineTotal(line) * rate) / 100, 0);
}
