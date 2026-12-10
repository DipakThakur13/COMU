import { product } from "./catalog.js";

/** One line per item: the unit price, and the line's total before discounts. */
export function priceLines(items) {
  return items.map(({ sku, qty }) => {
    const p = product(sku);
    return { sku, name: p.name, category: p.category, qty, unitCents: p.priceCents, lineCents: p.priceCents * qty };
  });
}
