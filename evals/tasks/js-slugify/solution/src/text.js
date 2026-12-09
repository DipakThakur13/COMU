export function slugify(title, { maxLength } = {}) {
  let slug = String(title ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!slug) return "untitled";
  if (maxLength !== undefined && slug.length > maxLength) {
    const cut = slug.slice(0, maxLength + 1);
    const at = cut.lastIndexOf("-");
    slug = at > 0 ? cut.slice(0, at) : slug.slice(0, maxLength);
    slug = slug.replace(/-+$/g, "");
  }
  return slug;
}

export function excerpt(text, words = 20) {
  const parts = text.split(/\s+/).filter(Boolean);
  return parts.length <= words ? parts.join(" ") : parts.slice(0, words).join(" ") + "…";
}
