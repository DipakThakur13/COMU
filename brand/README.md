# COMU brand assets

<p>
  <img src="comu-logo.svg" alt="COMU" height="40">
</p>

The sources for COMU's mark, lockup and app icon. The rules for using them, and the design
language they belong to, are in [docs/DESIGN_LANGUAGE.md](../docs/DESIGN_LANGUAGE.md).

| File | What it is |
|---|---|
| `comu-logo.svg` | The lockup, ink on light backgrounds, deep-signal caret |
| `comu-logo-inverse.svg` | The lockup, paper on dark backgrounds, signal caret |
| `comu-mark.svg`, `comu-mark-inverse.svg` | The mark alone, 32px and up |
| `comu-glyph.svg` | One-colour glyph fitted to a 24-unit grid, for 16 to 24px |
| `comu-tile.svg` | The app icon master |
| `render.mjs` | Renders `comu-tile.svg` to the extension's `icon.png` |

```bash
node brand/render.mjs
```

The SVGs are the sources. Nothing here is edited in a raster tool: change the SVG, then render.

| Colour | Hex |
|---|---|
| Ink | `#0F1115` |
| Paper | `#F5F3EE` |
| Signal | `#C6F24E` |
| Signal deep | `#4A7A00` |
