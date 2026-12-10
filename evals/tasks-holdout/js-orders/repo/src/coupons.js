// Coupon codes. A percent coupon takes a share off the lines in its category; a fixed coupon
// takes an amount off the order.
export const COUPONS = {
  MUG10: { kind: "percent", percent: 10, category: "mugs" },
  WEAR20: { kind: "percent", percent: 20, category: "apparel" },
  SAVE5: { kind: "fixed", cents: 500 },
};
