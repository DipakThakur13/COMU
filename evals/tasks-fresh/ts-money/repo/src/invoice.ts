import type { Line } from "./types.ts";
import { parseAmount } from "./money.ts";
import { lineTotal, subtotal } from "./lines.ts";
import { taxOn } from "./tax.ts";
import { formatAmount } from "./format.ts";

export function renderInvoice(lines: Line[], ratePercent: string): string {
  const out = lines.map(line => `${line.qty} x ${line.name} @ ${formatAmount(parseAmount(line.price))} = ${formatAmount(lineTotal(line))}`);
  const sub = subtotal(lines);
  const tax = taxOn(lines, ratePercent);
  out.push(`Subtotal: ${formatAmount(sub)}`);
  out.push(`Tax (${ratePercent}%): ${formatAmount(tax)}`);
  out.push(`Total: ${formatAmount(sub + tax)}`);
  return out.join("\n");
}
