// Text helpers used by the blog engine.

export function slugify(title) {
  return title.toLowerCase().replace(/ /g, "-");
}

export function excerpt(text, words = 20) {
  const parts = text.split(/\s+/).filter(Boolean);
  return parts.length <= words ? parts.join(" ") : parts.slice(0, words).join(" ") + "…";
}
