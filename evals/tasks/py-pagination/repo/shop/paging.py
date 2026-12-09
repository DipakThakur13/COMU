"""Pagination helpers for the product listing API."""

from math import floor


def page_count(total, per_page):
    """Number of pages needed to show `total` items, `per_page` at a time."""
    if per_page <= 0:
        raise ValueError("per_page must be positive")
    return floor(total / per_page)


def paginate(items, page, per_page=10):
    """Return the items on `page` (1-based) and paging metadata."""
    pages = page_count(len(items), per_page)
    if page < 1 or (pages and page > pages):
        raise ValueError(f"page {page} out of range 1..{pages}")
    start = (page - 1) * per_page
    return {
        "items": items[start:start + per_page],
        "page": page,
        "pages": pages,
        "has_next": page < pages,
    }
