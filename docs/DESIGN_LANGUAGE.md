# Instrument: COMU's design language

COMU presents itself as an **engineering instrument**, not an AI ornament. An instrument is
precise, legible at a glance, calm when nothing is happening, and unambiguous about what it is
measuring. Its readings can be trusted because it never decorates them.

This replaces the previous identity entirely: the neon cyan-to-violet mandala, glow, glass,
gradients, emoji navigation and borrowed Codicons are gone.

## Principles

1. **Instrument, not ornament.** No glow, no gradients for effect, no glass, no sparkles. Every
   mark on screen reports something.
2. **One signal.** A single colour, the signal lime, means *COMU is acting here*: the caret, a
   running state, progress. It is never decoration, never a button, never a setting.
3. **Ink and paper.** Everything that is not signal or status is the theme's own foreground and
   background. The primary control is ink on paper, inverted.
4. **Square geometry.** Corners are 2px: softened, not rounded. Rules are 1px hairlines. Status is
   carried by a 2px rail on a leading edge before it is carried by a fill.
5. **Data in the data face.** Paths, counts, timers, tokens, cost and legends are set in the
   editor's monospace font, with tabular figures. Prose is in the UI font.
6. **Shape before colour.** Every status has a shape, so it reads in high contrast and for people
   who do not see the colour.
7. **Motion is functional.** The caret blinks; progress moves. Nothing else animates, and
   `prefers-reduced-motion` stops even that.
8. **Theme-true.** Inside VS Code every colour derives from the active theme (light, dark, high
   contrast). The brand's fixed colours appear only where COMU owns the canvas: the logo, the
   marketplace tile, the README.

## The mark

A geometric **C** with a **block caret** in its mouth. The cursor marks where work is happening;
the C is COMU. The caret is the only element in the signal colour.

| Asset | File | Use |
|---|---|---|
| Lockup, on light | `brand/comu-logo.svg` | README, docs, anything on paper |
| Lockup, on dark | `brand/comu-logo-inverse.svg` | Dark pages, slides |
| Mark, on light / dark | `brand/comu-mark.svg`, `brand/comu-mark-inverse.svg` | Avatars, 32px and up |
| Glyph | `brand/comu-glyph.svg` | 16 to 24px, one colour: activity bar, favicon |
| Tile | `brand/comu-tile.svg` | App icon; rendered to `apps/vscode-extension/resources/icon.png` by `node brand/render.mjs` |
| Panel lockup | `BrandLockup` in `apps/webview` | The same geometry, coloured by the theme |

**Construction** (64-unit master): ring radius 19 on centre (30, 32), stroke 9, mouth ±50°; caret
9 × 14 at (39, 25). The wordmark draws o, m and u on the same stroke, so the mark is the first
letter. Round letters overshoot flat ones by one unit top and bottom.

**Small sizes.** Below 32px the master's caret closes against the arc ends and the mark reads as a
G. Use the glyph, which is drawn separately on a 24-unit grid with a guaranteed gap.

**Do not** add effects (glow, shadow, gradient), recolour the ring in the signal colour, put the
caret in any colour but signal (or the single colour of a one-colour use), rotate, outline, or
place the full-colour mark on a mid-tone background.

## Colour

| Name | Value | Role |
|---|---|---|
| Ink | `#0F1115` | Ring and letters on light; tile background |
| Paper | `#F5F3EE` | Ring and letters on dark |
| Signal | `#C6F24E` | The caret on dark |
| Signal deep | `#4A7A00` | The caret on light (AA for large marks on paper) |

Inside the panel these are **not** used literally. `--comu-signal` is mixed from the theme's
`charts.green` and `charts.yellow` (55/45), which lands near Signal in dark themes and near Signal
deep in light ones, and becomes the theme's own bright green in high contrast. The theming tests
in `apps/webview/tests/theming.test.ts` enforce that no component style carries a literal colour.

## Type

| Role | Face | Size | Treatment |
|---|---|---|---|
| Prose, titles | UI font (`--comu-font`) | 12 to 16px | Sentence case |
| Data | Editor monospace (`--comu-font-mono`) | 11 to 12px | Tabular figures |
| Legends (tags, tabs, labels) | Editor monospace | 10px (`--comu-label-size`) | Upper case, tracked 0.09em, weight 600 |

## Status

| State | Shape | Token |
|---|---|---|
| Running | Blinking caret | `--comu-status-running` (= signal) |
| Passed | Tick | `--comu-status-ok` |
| Failed | Octagon with a cross | `--comu-status-error` |
| Warning, unverified | Triangle | `--comu-status-warn` |
| Waiting for you | Shield with a node | `--comu-status-waiting` |
| Idle | Square node | `--comu-text-muted` |

Status appears as a **tag** (rectangular, 1px border in the status colour, monospace legend), as
a **rail** on a card or turn, or as the **rule** on top of the approval card, which is the one
place the stream stops for a person.

## Icons

Drawn for COMU in `apps/webview/src/components/primitives/glyphs.ts`.

- 16-unit grid, live area 1 to 15.
- 1.5 stroke, square caps, mitred joins, `currentColor`.
- Straight segments wherever a curve is not the point.
- The **square node** (a filled square, 1.5 to 3 units) is the recurring accent: the end of the
  progress arc, the knobs of settings, the centre of the approval shield and the repair patch.
- A new icon must share this grammar. If it needs a curve, check it at 14px on dark and light
  before adding it.

## Layout

- 4px grid (`--comu-space-1` to `--comu-space-5`).
- The narrowest supported panel is 280px; nothing scrolls horizontally and no word breaks inside
  itself (enforced by the layout invariants in `apps/webview/tests/visual/panel.spec.ts`).
- Lists are ruled indexes (hairline between items, a monospace number), not stacks of filled
  buttons.

## Motion

| What | How |
|---|---|
| Caret | `comu-blink`, on 62% of a 1.1s cycle, stepped |
| Hover | 80ms colour and border |
| Index hover | 140ms indent |

Nothing else moves. Reduced motion stops the caret, which then stays solid.
