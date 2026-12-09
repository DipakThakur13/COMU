"""A small stock ledger."""


class OutOfStock(Exception):
    pass


class Inventory:
    def __init__(self):
        self._stock = {}

    def add(self, sku, qty):
        if qty <= 0:
            raise ValueError("qty must be positive")
        self._stock[sku] = self._stock.get(sku, 0) + qty

    def remove(self, sku, qty):
        if qty <= 0:
            raise ValueError("qty must be positive")
        have = self._stock.get(sku, 0)
        if qty > have:
            raise OutOfStock(sku)
        if qty == have:
            del self._stock[sku]
        else:
            self._stock[sku] = have - qty

    def count(self, sku):
        return self._stock.get(sku, 0)

    def low_stock(self, threshold):
        """SKUs with at most `threshold` units, sorted."""
        return sorted(s for s, q in self._stock.items() if q <= threshold)

    def total_units(self):
        return sum(self._stock.values())

    def skus(self):
        return sorted(self._stock)
