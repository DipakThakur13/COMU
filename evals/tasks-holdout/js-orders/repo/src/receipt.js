import { formatCents } from "./money.js";

export function renderReceipt(totals) {
  const out = [];
  for (const l of totals.lines) out.push(`${l.qty} x ${l.name}  ${formatCents(l.lineCents)}`);
  out.push(`Subtotal: ${formatCents(totals.subtotal)}`);
  if (totals.discount) out.push(`Discount: -${formatCents(totals.discount)}`);
  out.push(`Tax: ${formatCents(totals.tax)}`);
  out.push(`Shipping: ${formatCents(totals.shipping)}`);
  out.push(`Total: ${formatCents(totals.total)}`);
  return out.join("\n");
}
