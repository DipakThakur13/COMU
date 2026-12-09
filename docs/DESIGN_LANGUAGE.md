# COMU's design language

Two layers, kept deliberately separate:

- **The brand: Instrument.** COMU's mark, colours and icon grammar, drawn for it: an engineering
  instrument rather than an AI ornament. No glow, no gradients, no glass. This is what makes COMU
  recognisable.
- **The panel: Workbench.** How the panel inside VS Code looks and behaves: layered surfaces mixed
  from the editor's theme, one signal colour, and COMU's work drawn as a timeline. Its patterns are
  the ones people already know from terminal coding agents (one column of conversation, a prompt
  box that holds its controls, a numbered permission prompt). Its look is COMU's own.

The previous identity (the neon cyan-to-violet mandala, emoji navigation, borrowed Codicons), the
tabbed panel, and the flat "Instrument panel" that followed it are gone.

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

## The panel: Workbench

### Surfaces

Nothing in the panel is a literal colour. The theme's background and foreground are mixed into
three **layers**, each a little further from the background:

| Token | Mix | Used for |
|---|---|---|
| `--comu-layer-1` | 4.5% ink | Cards, the to-do strip, code chips |
| `--comu-layer-2` | 8% ink | The prompt box, answers in a permission prompt, hover |
| `--comu-layer-3` | 14% ink | Your messages, the selected control |

Lines are mixed the same way (`--comu-border` 11%, `--comu-border-strong` 22%), so a dark theme
gets faint grey and a light one faint ink without either being written down. Raised things (the
permission prompt, menus) carry `--comu-elevation`. High contrast removes every fill and shadow;
shapes that are drawn by their fill alone take `--comu-edge`, which is transparent until then.

**One signal.** `--comu-signal`, lime, means "COMU's, and live": the caret in the mark, the node of
a running step, the focus ring of the prompt box, the send button, the line along the top of the
prompt box while COMU works, the selected settings scope and category. Nothing else is lime.

### Principles

1. **The conversation is the panel.** The top bar holds history, the conversation's title, a chip
   that says whose turn it is, the changes count, New conversation, Settings and a menu. Everything
   else opens from there and comes back with Back or Esc.
2. **COMU's work is a timeline.** Each step is a 20px node with the action in bold and its subject
   in a code chip; consecutive steps are joined by a rail. The node carries the step's state:
   lime and pulsing while it runs, red when it failed, blue when it waits for you. Routine reads
   and searches are muted; counts and sizes sit at the right edge and give way first when the panel
   is narrow.
3. **Prose on the page, your words in a bubble.** COMU's text is plain on the background. Your
   message is a right-aligned bubble on layer 3. A turn ends in a capsule that says how it ended,
   with the time, tokens and cost beside it.
4. **Status is a colour and a shape.** Every pill and outcome carries a glyph whose shape differs,
   so status reads in high contrast and without colour.
5. **Questions get numbered answers on a raised sheet.** A permission prompt rises above the prompt
   box with a blue rule along its top: the kind of request, then a question ("Make this edit to
   login.ts?"), then what it would do. Yes is the one filled answer; "don't ask again" answers go
   narrowest first; the broadest is dashed in amber; No has Esc. Focus lands on the sheet, never on
   Yes, so a stray Enter approves nothing.
6. **The prompt box holds its controls.** The open file rides above the input as a chip. The footer
   has the permission level (Shift+Tab cycles it), @ and /, then the model and a round send button
   that becomes Stop while COMU works.
7. **The home screen is a starting point.** COMU's mark, "What should we work on?", a setup card
   until a model is connected, four starters, the three most recent conversations, and the keys
   worth knowing.
8. **Rewind is a message action.** Hovering a prompt offers "Rewind code to here" when that turn
   changed files; a rewound turn says so beneath its prompt.
9. **A reading column.** In an editor tab the conversation, the prompt box and the permission prompt
   keep to 820px and centre, instead of running the width of the screen.

### Settings

Settings are levels, not one long page:

- **Home**: a search box and a card per category, each saying what it is set to now
  ("150 steps · 30 min", "3 connected · starts with Nemotron 3.5 Lightning").
- **Category pages**: Models & providers, Permissions, Agent, Sandbox, Local models, MCP servers,
  Advanced. Each row has a label, what it does, its control (switch, choice cards, number or text
  field checked before it is sent, model picker), and a note when the other scope decides.
- **Provider pages**, under Models & providers.

A breadcrumb says where you are; Back and Esc go up one level. At 620px and wider the categories
stay in a rail beside the page. **User or Workspace** is chosen once, at the top, and every change
on the page is saved there; a row set in the scope you are not editing says so ("This workspace
sets 60 steps, which applies here.") and each row can be reset. The settings the panel shows and
the checks it makes come from one table, `packages/ui-state/src/settings.ts`, which a test holds to
the extension's `package.json`.

### In the terminal

The full-screen session (`comu`) draws the same rows in the same order, as near as a terminal gets:

```
▌ add rate limiting to the login endpoint
┌ Explored src/auth                                    3 entries
├ Read login.ts                                        120 lines
└ Edited login.ts                                         +12 −3

  Added a per-IP limiter to the login route.

✓ Task complete · 32s
╭──────────────────────────────────────────────────────────────╮
│ >                                                            │
╰──────────────────────────────────────────────────────────────╯
```

Your words sit behind a bar; COMU's are plain prose. A run of steps shares a rail (┌ ├ └), each
step's measure at the right edge and what went wrong beneath it, the rail coloured by the step's
state. A turn ends with a glyph that says how (✓, ✗, !). The prompt box carries the signal. Colour
only on a terminal, and never when `NO_COLOR` is set.

### Status

| State | Node / dot | Glyph (pills and outcomes) | Token |
|---|---|---|---|
| Working | Signal lime, pulsing | COMU's caret | `--comu-status-running` |
| Done | Green | Tick | `--comu-status-ok` |
| Failed | Red | Octagon with a cross | `--comu-status-error` |
| Warning, unverified | Amber | Triangle | `--comu-status-warn` |
| Waiting for you | Blue | Shield with a node | `--comu-status-waiting` |
| Idle | Faint | Dot | `--comu-status-idle` |

### Measures and motion

- 4px spacing grid; 14px page margin (`--comu-page`); 20px timeline nodes (`--comu-node`).
- Type 11, 12, 13, 15 and 19px. Proportional type for prose and actions, the editor's monospace for
  subjects, code, diffs and output.
- Corners 5px for controls and chips, 8px for cards and answers, 12px for the prompt box, the
  permission prompt and message bubbles.
- The narrowest supported panel is 280px: nothing scrolls horizontally and no word breaks inside
  itself (the layout invariants in `apps/webview/tests/visual/panel.spec.ts`).
- Functional motion only: a running node pulses, the prompt box's top edge sweeps while COMU
  works, sheets rise in 160ms, hover fades are 90ms. Reduced motion stops all of it.
