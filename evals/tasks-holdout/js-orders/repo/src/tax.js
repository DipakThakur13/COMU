// Sales tax by region, in basis points (1/100 of a percent).
export const REGIONS = {
  NY: { taxBp: 800, shippingCents: 599 },
  CA: { taxBp: 725, shippingCents: 799 },
  OR: { taxBp: 0, shippingCents: 799 },
};

export function taxOn(cents, region) {
  return Math.round((cents * REGIONS[region].taxBp) / 10000);
}
