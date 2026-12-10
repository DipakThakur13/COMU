import { REGIONS } from "./tax.js";

export const FREE_SHIPPING_FROM_CENTS = 5000;

/** Shipping for an order: free from $50 of goods (before discounts), otherwise the region's rate. */
export function shippingFor(subtotalCents, region) {
  return subtotalCents >= FREE_SHIPPING_FROM_CENTS ? 0 : REGIONS[region].shippingCents;
}
