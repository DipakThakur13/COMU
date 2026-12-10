// Orders arrive as JSON: { "items": [{ "sku": "mug", "qty": 2 }], "coupon": "MUG10", "region": "NY" }
export function parseOrder(text) {
  const raw = JSON.parse(text);
  return {
    items: (raw.items ?? []).map(i => ({ sku: String(i.sku), qty: Number(i.qty ?? 1) })),
    coupon: raw.coupon ? String(raw.coupon).toUpperCase() : undefined,
    region: String(raw.region ?? "NY").toUpperCase(),
  };
}
