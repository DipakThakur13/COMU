import { CATALOG } from "./catalog.js";
import { REGIONS } from "./tax.js";

export function validateOrder(order) {
  const errors = [];
  if (order.items.length === 0) errors.push("the order has no items");
  for (const item of order.items) {
    if (!CATALOG[item.sku]) errors.push(`unknown product ${item.sku}`);
    if (!Number.isInteger(item.qty) || item.qty < 1) errors.push(`bad quantity for ${item.sku}`);
  }
  if (!REGIONS[order.region]) errors.push(`we do not ship to ${order.region}`);
  return errors;
}
