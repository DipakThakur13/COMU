/*
 * The COMU icon set.
 *
 * Drawn for this interface on one 16-unit grid, in the "Instrument" language described in
 * docs/DESIGN_LANGUAGE.md: a 1.5 stroke, square caps and mitred joins, straight segments where a
 * curve is not the point, and the brand's square node as the recurring accent. Status glyphs differ
 * by shape as well as colour (passed: a tick; error: an octagon; warning: a triangle; info: a
 * circle), so they read in high contrast themes and for people who do not see the colours.
 *
 * Each entry is the inside of an <svg viewBox="0 0 16 16"> whose stroke and fill come from Icon.
 * Strokes inherit; an element that is filled says so with fill="currentColor" stroke="none".
 * Build-time constants: never model-supplied content.
 */

const NODE = (x: number, y: number, s = 3) => `<rect x="${x}" y="${y}" width="${s}" height="${s}" fill="currentColor" stroke="none"/>`;

export const GLYPHS = {
  // ── Status ─────────────────────────────────────────────────────────────
  check: `<path d="M3 8.5 6.5 12 13 4.5"/>`,
  error: `<path d="M5.5 1.75h5l3.75 3.75v5l-3.75 3.75h-5L1.75 10.5v-5z"/><path d="M6 6l4 4M10 6l-4 4"/>`,
  warning: `<path d="M8 1.75 14.5 13.75h-13z"/><path d="M8 6.25v3"/>${NODE(7.25, 10.75, 1.5)}`,
  info: `<circle cx="8" cy="8" r="6.25"/><path d="M8 7.25v4.25"/>${NODE(7.25, 4.25, 1.5)}`,
  sync: `<path d="M8 2.5a5.5 5.5 0 1 1-5.5 5.5"/>${NODE(1, 6.5)}`,
  dot: `<circle cx="8" cy="8" r="3.5" fill="currentColor" stroke="none"/>`,

  // ── Navigation ─────────────────────────────────────────────────────────
  chevronRight: `<path d="M6 3.5 10.5 8 6 12.5"/>`,
  chevronDown: `<path d="M3.5 6 8 10.5 12.5 6"/>`,
  close: `<path d="M3.5 3.5l9 9M12.5 3.5l-9 9"/>`,

  // ── Work ───────────────────────────────────────────────────────────────
  file: `<path d="M3.25 1.75h6.25l3.25 3.25v9.25h-9.5z"/><path d="M9.5 1.75V5h3.25"/>`,
  create: `<path d="M3.25 1.75h6.25l3.25 3.25v9.25h-9.5z"/><path d="M8 7.25v5M5.5 9.75h5"/>`,
  folder: `<path d="M1.75 3.25H6l1.5 1.5h6.75v8H1.75z"/>`,
  edit: `<path d="M2.5 13.5 3 10.5 10.5 3 13 5.5 5.5 13z"/><path d="M9 4.5 11.5 7"/>`,
  diff: `<path d="M2.5 4.75h5M5 2.25v5M8.5 11.25h5"/><path d="M12.75 2.75 3.25 13.25"/>`,
  search: `<circle cx="7" cy="7" r="4.5"/><path d="M10.5 10.5 14 14"/>`,
  // An eye drawn as a lens of straight segments, the node its pupil: show and hide what was typed.
  eye: `<path d="M1.5 8 5 4.25h6L14.5 8 11 11.75H5z"/>${NODE(6.5, 6.5)}`,
  eyeOff: `<path d="M1.5 8 5 4.25h6L14.5 8 11 11.75H5z"/>${NODE(6.5, 6.5)}<path d="M2.25 13.75 13.75 2.25"/>`,
  terminal: `<path d="M1.75 2.75h12.5v10.5H1.75z"/><path d="M4.5 6l2 2-2 2"/><rect x="8" y="9.25" width="3.5" height="1.5" fill="currentColor" stroke="none"/>`,
  git: `<circle cx="8" cy="8" r="2.75"/><path d="M1 8h4.25M10.75 8H15"/>`,

  // ── The loop ───────────────────────────────────────────────────────────
  plan: `${NODE(2, 3, 2)}<path d="M6.5 4H14"/>${NODE(2, 7, 2)}<path d="M6.5 8H14"/><path d="M2.75 11.75h.5v.5h-.5z"/><path d="M6.5 12H11"/>`,
  verification: `<path d="M1.75 1.75h12.5v12.5H1.75z"/><path d="M4.75 8.25 7 10.5l4.25-4.75"/>`,
  // To-do boxes: pending, and in progress (a block where the tick will go).
  todo: `<rect x="2.25" y="2.25" width="11.5" height="11.5" rx="1.5"/>`,
  todoActive: `<rect x="2.25" y="2.25" width="11.5" height="11.5" rx="1.5"/><rect x="5.5" y="5.5" width="5" height="5" rx="0.5" fill="currentColor" stroke="none"/>`,
  todoDone: `<rect x="2.25" y="2.25" width="11.5" height="11.5" rx="1.5"/><path d="M5 8.25 7.1 10.25 11 5.75"/>`,
  diagnosis: `<path d="M1 8.5h3.5l2-5 3 9 2-4H15"/>`,
  repair: `<path d="M1.75 10.5 10.5 1.75l3.75 3.75-8.75 8.75z"/>${NODE(6.5, 6.5)}`,
  worker: `<path d="M2 2h4.5v4.5H2zM9.5 9.5H14V14H9.5z"/><path d="M4.25 6.5v5.25H9.5"/>`,
  approval: `<path d="M8 1.5l5.75 2v4.75L8 14.5 2.25 8.25V3.5z"/>${NODE(6.5, 5.5)}`,
  memory: `<path d="M2 2.5h12v3H2zM2 6.5h12v3H2zM2 10.5h12v3H2z"/>`,
  history: `<path d="M2.5 8a5.5 5.5 0 1 0 1.6-3.9"/><path d="M2 2.25V4.6h2.35"/><path d="M8 5v3l2 1.5"/>`,

  // ── Controls ───────────────────────────────────────────────────────────
  stop: `<rect x="3" y="3" width="10" height="10" fill="currentColor" stroke="none"/>`,
  send: `<path d="M2.5 8H13M9 4l4 4-4 4"/>`,
  arrowUp: `<path d="M8 13.5V3M3.75 7.25 8 3l4.25 4.25"/>`,
  settings: `<path d="M2 4h12M2 8h12M2 12h12"/>${NODE(9, 2.5)}${NODE(3.5, 6.5)}${NODE(7, 10.5)}`,
  plus: `<path d="M8 2.5v11M2.5 8h11"/>`,
  more: `${NODE(2, 6.5)}${NODE(6.5, 6.5)}${NODE(11, 6.5)}`,
  copy: `<path d="M5.25 5.25h8v8.5h-8z"/><path d="M10.75 5.25V2.25h-8.5v8.5h3"/>`,
  at: `<circle cx="8" cy="8" r="2.5"/><path d="M10.5 5.5v3.75c0 1.25 2.75 1.25 3-1.25A5.75 5.75 0 1 0 11 13"/>`,
  slash: `<path d="M10.5 2.5 5.5 13.5"/>`,
  back: `<path d="M13 8H3M7 4 3 8l4 4"/>`,
  shield: `<path d="M8 1.75 13.25 3.75v4c0 3.25-2.25 5.5-5.25 6.5-3-1-5.25-3.25-5.25-6.5v-4z"/>`,

  // ── COMU itself: the mark, fitted to 16 ───────────────────────────────
  agent: `<path d="M9.22 4.11A4.75 4.75 0 1 0 9.22 11.89" stroke-width="2"/><rect x="8.5" y="6.5" width="2.25" height="3" fill="currentColor" stroke="none"/>`
} as const;

export type GlyphName = keyof typeof GLYPHS;
