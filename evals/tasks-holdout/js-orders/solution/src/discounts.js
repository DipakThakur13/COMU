import { COUPONS } from "./coupons.js";
import { percentOf, sum } from "./money.js";

/** How much a coupon takes off the priced lines, in cents. Never more than the lines cost. */
export function discountFor(lines, code) {
  if (!code) return 0;
  const coupon = COUPONS[code];
  if (!coupon) return 0;
  const subtotal = sum(lines.map(l => l.lineCents));
  if (coupon.kind === "fixed") return Math.min(coupon.cents, subtotal);
  const eligible = lines.filter(l => l.category === coupon.category);
  return sum(eligible.map(l => percentOf(l.lineCents, coupon.percent)));
}
