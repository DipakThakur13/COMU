import { formatCents, toCents } from "./money.js";

export class Cart {
  constructor() {
    this.lines = [];
  }

  add(name, unitPrice, qty = 1) {
    this.lines.push({ name, unitCents: toCents(unitPrice), qty });
    return this;
  }

  subtotalCents() {
    return this.lines.reduce((sum, l) => sum + l.unitCents * l.qty, 0);
  }

  totalCents(discountPercent = 0) {
    const subtotal = this.subtotalCents();
    return subtotal - Math.round((subtotal * discountPercent) / 100);
  }

  summary(discountPercent = 0) {
    return formatCents(this.totalCents(discountPercent));
  }
}
