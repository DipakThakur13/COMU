// Products by SKU. Prices are in cents.
export const CATALOG = {
  mug: { name: "Mug", priceCents: 1200, category: "mugs" },
  "mug-xl": { name: "Mug XL", priceCents: 1600, category: "mugs" },
  tee: { name: "T-shirt", priceCents: 2000, category: "apparel" },
  cap: { name: "Cap", priceCents: 1500, category: "apparel" },
  sticker: { name: "Sticker pack", priceCents: 350, category: "stationery" },
};

export function product(sku) {
  const p = CATALOG[sku];
  if (!p) throw new Error(`unknown product ${sku}`);
  return p;
}
