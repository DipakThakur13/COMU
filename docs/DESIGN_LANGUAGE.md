# COMU's design language

Two layers, kept deliberately separate:

- **The brand: Instrument.** COMU's mark, colours and icon grammar, drawn for it: an engineering
  instrument rather than an AI ornament. No glow, no gradients, no glass. This is what makes COMU
  recognisable.
- **The panel: the conventions of Claude Code's interface.** Inside VS Code, the panel follows the
  interaction patterns people already know from Claude Code: one column of conversation, the
  prompt in a compact box, tool calls as one line each, a numbered permission prompt, a rounded
  prompt box with its controls inside. COMU adopts the patterns only. It does not use Anthropic's
  name, logo, spinner glyph or brand colour; where that interface uses its brand accent, COMU uses
  its own signal lime.

The previous identity (the neon cyan-to-violet mandala, emoji navigation, borrowed Codicons) and
the tabbed panel are gone.

## The brand: Instrument

### The mark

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

### Colour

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

### Icons

Drawn for COMU in `apps/webview/src/components/primitives/glyphs.ts`.

- 16-unit grid, live area 1 to 15.
- 1.5 stroke, square caps, mitred joins, `currentColor`.
- Straight segments wherever a curve is not the point.
- The **square node** (a filled square, 1.5 to 3 units) is the recurring accent: the end of the
  progress arc, the knobs of settings, the centre of the approval shield and the repair patch.
- A new icon must share this grammar. If it needs a curve, check it at 14px on dark and light
  before adding it.

## The panel

### Principles

1. **The conversation is the panel.** No tab bar. The header names the session by its first
   request; the change review is a toggle in the header, the task details a strip above the prompt.
2. **One line per tool call.** A status dot, the action in bold, its subject in the code face; the
   result hangs beneath behind an elbow (`└ 3 entries`). Routine reads and searches are muted.
3. **Prose on the page.** The assistant's words are plain text behind a quiet dot, never in a box.
   The user's prompt is the box: compact, sized to its text.
4. **Status is a dot, and a shape.** Dots carry colour (green done, red failed, blue waiting for
   you, signal lime working, amber warning); outcomes and pills also carry a glyph whose shape
   differs, so status reads in high contrast and without colour.
5. **Questions get numbered answers.** A permission prompt asks a question ("Make this edit to
   login.ts?") and lists answers: 1 Yes, then the narrowest "don't ask again" first, the broadest
   last and asking twice, and No with Esc. Focus lands on the card, never on Yes, so a stray Enter
   approves nothing (COMU's rule, stricter than its model).
6. **The prompt box holds its controls.** Permission level first (Shift+Tab cycles it), then mode
   and model, in the box's own footer. One button sends, and becomes Stop while COMU works.
7. **Say what is happening, and how to stop it.** The live line at the foot of the thread: COMU's
   caret, the action in bold, then `(12s · esc to interrupt)`.
8. **Rewind is a message action.** Hovering a prompt offers "Rewind code to here" when that turn
   changed files; a rewound turn says so beneath its prompt.
9. **Theme-true.** Every colour derives from the active theme (light, dark, high contrast); the
   theming tests enforce it. Proportional type for prose and actions, the editor's monospace for
   subjects, code, diffs and output. Corners 4px for controls, 6px for boxes; 1px subtle borders.

### Status

| State | Dot | Glyph (pills and outcomes) | Token |
|---|---|---|---|
| Working | Signal lime, blinking | COMU's caret | `--comu-status-running` |
| Done | Green | Tick | `--comu-status-ok` |
| Failed | Red | Octagon with a cross | `--comu-status-error` |
| Warning, unverified | Amber | Triangle | `--comu-status-warn` |
| Waiting for you | Blue | Shield with a node | `--comu-status-waiting` |
| Idle | Faint | Dot | `--comu-status-idle` |

### Layout and motion

- 4px spacing grid; an 18px left gutter for the thread's dots.
- The narrowest supported panel is 280px: nothing scrolls horizontally and no word breaks inside
  itself (the layout invariants in `apps/webview/tests/visual/panel.spec.ts`).
- Functional motion only: the working dot and caret blink; hover fades are 90ms. Reduced motion
  stops the blinking.

