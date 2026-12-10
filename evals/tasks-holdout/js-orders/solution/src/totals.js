import { priceLines } from "./pricing.js";
import { discountFor } from "./discounts.js";
import { taxOn } from "./tax.js";
import { shippingFor } from "./shipping.js";
import { sum } from "./money.js";

/** Everything on the receipt, in cents. Shipping is not taxed. */
export function computeTotals(order) {
  const lines = priceLines(order.items);
  const subtotal = sum(lines.map(l => l.lineCents));
  const discount = discountFor(lines, order.coupon);
  const tax = taxOn(subtotal - discount, order.region);
  const shipping = shippingFor(subtotal, order.region);
  return { lines, subtotal, discount, tax, shipping, total: subtotal - discount + tax + shipping };
}
