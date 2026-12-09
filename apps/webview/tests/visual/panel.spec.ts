import { test, expect, Page } from "@playwright/test";

/**
 * Visual regression over the full harness matrix.
 *
 * Every fixture, in each theme family, at each panel width. This is the only check that can see
 * the defect class the rebuild exists to fix: a colour that does not follow the theme, a control
 * that overflows a narrow panel, a word broken in half. None of it is visible to typecheck, lint
 * or a DOM assertion.
 */

const FIXTURES = [
  "idle",
  "running",
  "approval",
  "approval-create",
  "approval-command",
  "approval-push",
  "completed",
  "chat",
  "changes",
  "failed",
  "settings",
  "settings-agent",
  "settings-models",
  "settings-provider",
  "settings-workspace",
  "long",
  "thread",
  "history",
  "drawer-overview",
  "drawer-verification",
  "drawer-workers",
  "drawer-memory"
] as const;

/**
 * The drawer fixtures are one event fixture viewed with a different surface open, so they share a
 * fixture id and differ only in which drawer tab is expanded.
 */
const DRAWER: Partial<Record<(typeof FIXTURES)[number], string>> = {
  "drawer-overview": "overview",
  "drawer-verification": "verification",
  "drawer-workers": "workers",
  "drawer-memory": "memory"
};

/** The Changes fixture is only meaningful with that surface selected; History is a finished one, listed. */
const SURFACE: Partial<Record<(typeof FIXTURES)[number], string>> = { changes: "changes", history: "history" };
const BASE: Partial<Record<(typeof FIXTURES)[number], string>> = { history: "completed" };

/**
 * Settings is a full-panel view rather than an event fixture: its home, a page of rows, the page
 * that lists providers, one provider, and a page saved for the workspace, where rows show what the
 * other scope sets.
 */
const SETTINGS: Partial<Record<(typeof FIXTURES)[number], string>> = {
  settings: "",
  "settings-agent": "&page=agent",
  "settings-models": "&page=models",
  "settings-provider": "&page=provider:nvidia",
  "settings-workspace": "&page=sandbox&scope=workspace"
};
const THEMES = ["dark", "light", "hc-dark"] as const;
const WIDTHS = [280, 400, 900] as const;

/**
 * Fixed so the elapsed clock and any date formatting are the same on every run.
 *
 * `setFixedTime`, not `install`: an installed clock still advances, so the elapsed seconds in the
 * header and the live status line rendered a second or two apart between runs. That was the whole
 * of the measured run-to-run noise, and it is the reason the tolerance used to need to be loose.
 */
const FROZEN_NOW = new Date("2026-09-20T10:04:30.000Z");

async function openPanel(page: Page, fixture: string, theme: string, width: number, speed = 0) {
  await page.clock.setFixedTime(FROZEN_NOW);
  const surface = SURFACE[fixture as (typeof FIXTURES)[number]];
  // speed=0 delivers the whole fixture at once: no paced replay, nothing in flight.
  const settingsPage = SETTINGS[fixture as (typeof FIXTURES)[number]];
  const settings = settingsPage === undefined ? "" : `&settings=1${settingsPage}`;
  const drawer = DRAWER[fixture as (typeof FIXTURES)[number]];
  const fixtureId = settingsPage !== undefined ? "idle" : drawer ? "drawer" : (BASE[fixture as (typeof FIXTURES)[number]] ?? fixture);
  await page.goto(`/?fixture=${fixtureId}&theme=${theme}&width=${width}&speed=${speed}${surface ? `&surface=${surface}` : ""}${drawer ? `&drawer=${drawer}` : ""}${settings}`);
  await page.waitForSelector("body[data-comu-harness-settled='1']");
  await page.waitForFunction(() => document.fonts.status === "loaded");
  const frame = page.locator("#comu-harness-frame");
  await expect(frame).toBeVisible();
  return frame;
}

for (const theme of THEMES) {
  for (const width of WIDTHS) {
    test.describe(`${theme} @ ${width}px`, () => {
      for (const fixture of FIXTURES) {
        test(`${fixture}`, async ({ page }) => {
          const frame = await openPanel(page, fixture, theme, width);
          await expect(frame).toHaveScreenshot(`${fixture}-${theme}-${width}.png`);
        });
      }
    });
  }
}

/**
 * Every way the activity stream has drawn one row on top of another, as readable lines.
 *
 * The stream is virtualised: its rows flow inside one window, translated to the first rendered
 * row's offset, and the canvas around that window is as tall as the virtualizer believes the rows
 * are. Whatever follows the canvas in the scroller, the streaming reply, is placed by that belief
 * rather than by the rows. So a row the virtualizer measured wrong does not move its neighbours
 * inside the window; it moves the end of the canvas, and the next thing drawn lands on top of the
 * last rows. Both halves are checked: the symptom (consecutive boxes intersect) and the cause (the
 * canvas does not end where the rows it lays out end).
 *
 * Half a pixel absorbs layout snapping and nothing a person could see.
 */
async function rowStackingProblems(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const EPSILON = 0.5;
    const log = document.querySelector<HTMLElement>("#comu-harness-frame [role='log']");
    const items = log ? [...log.querySelectorAll<HTMLElement>("[data-index]")] : [];
    if (!log || items.length === 0) return ["the activity stream rendered no rows"];

    const windowEl = items[0].parentElement as HTMLElement;
    const canvas = windowEl.parentElement as HTMLElement;
    const describe = (el: Element) => (el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 40);
    const round = (n: number) => Math.round(n * 10) / 10;
    // What is drawn is the row inside each measured item, then whatever follows the list.
    const rows = [
      ...items.map(item => ({ el: item.firstElementChild ?? item, label: `row ${item.dataset.index} "${describe(item)}"` })),
      ...[...log.children].filter(el => el !== canvas).map(el => ({ el, label: `"${describe(el)}" after the list` }))
    ].map(({ el, label }) => {
      const rect = el.getBoundingClientRect();
      return { label, top: rect.top, bottom: rect.bottom };
    });

    const problems: string[] = [];
    for (let i = 1; i < rows.length; i += 1) {
      const above = rows[i - 1];
      const below = rows[i];
      if (below.top < above.bottom - EPSILON) {
        problems.push(`${below.label} starts at ${round(below.top)}, inside ${above.label}, which ends at ${round(above.bottom)}`);
      }
    }

    // Every fixture here follows the tail, so the last entry is in the window and the window must end
    // exactly where the canvas does. Anything else means the sizes the canvas was built from are wrong.
    if (log.scrollHeight - log.scrollTop - log.clientHeight >= 1) {
      problems.push(`the stream is not following the tail (scrollTop ${log.scrollTop} of ${log.scrollHeight - log.clientHeight})`);
    } else {
      const canvasBottom = canvas.getBoundingClientRect().bottom;
      const rowsBottom = windowEl.getBoundingClientRect().bottom;
      if (Math.abs(canvasBottom - rowsBottom) > EPSILON) {
        problems.push(`the canvas ends at ${round(canvasBottom)} but its rows end at ${round(rowsBottom)}`);
      }
    }
    return problems;
  });
}

/** Fixtures whose stream holds enough kinds of row, user, routine, grouped, message and outcome, to stack. */
const STACKED = ["running", "completed", "long", "thread"] as const;

test.describe("layout invariants", () => {
  for (const theme of THEMES) {
    for (const width of WIDTHS) {
      for (const fixture of STACKED) {
        test(`${fixture} draws no row over another (${theme} @ ${width}px)`, async ({ page }) => {
          await openPanel(page, fixture, theme, width);
          expect(await rowStackingProblems(page)).toEqual([]);
        });
      }
    }
  }

  // How the panel really receives a task: a burst, then events one at a time. Each arrival
  // re-renders rows that were measured on an earlier pass, which a single delivery never does.
  for (const fixture of STACKED) {
    test(`${fixture} draws no row over another when its events arrive over time`, async ({ page }) => {
      await openPanel(page, fixture, "dark", 400, 40);
      expect(await rowStackingProblems(page)).toEqual([]);
    });
  }

  test("expanding and collapsing a group moves the rows after it rather than drawing under them", async ({ page }) => {
    await openPanel(page, "running", "dark", 400);
    const group = page.locator("#comu-harness-frame [role='log'] button", { hasText: "Read 3 files" });
    await group.click();
    await expect(group).toHaveAttribute("aria-expanded", "true");
    await expect.poll(() => rowStackingProblems(page)).toEqual([]);
    await group.click();
    await expect(group).toHaveAttribute("aria-expanded", "false");
    await expect.poll(() => rowStackingProblems(page)).toEqual([]);
  });

  for (const fixture of FIXTURES) {
    test(`${fixture} never scrolls horizontally at 280px`, async ({ page }) => {
      await openPanel(page, fixture, "dark", 280);
      // A horizontal scrollbar at the narrowest supported width is a layout defect, not a taste call.
      const result = await page.evaluate(() => {
        const frame = document.getElementById("comu-harness-frame");
        if (!frame) return { panelScrolls: false, pushers: [] as string[] };
        const pushers = [...frame.querySelectorAll<HTMLElement>("*")]
          .filter(el => {
            const style = getComputedStyle(el);
            // Only overflow-visible content actually pushes the layout wider. A scroller is meant to
            // scroll, a clipped element is ellipsised on purpose, and 1px boxes are reader-only text.
            if (style.overflowX !== "visible") return false;
            if (el.clientWidth <= 1 || el.clientHeight <= 1) return false;
            return el.scrollWidth > el.clientWidth + 1;
          })
          .map(el => `${el.tagName.toLowerCase()}.${el.className}`.slice(0, 80));
        return { panelScrolls: frame.scrollWidth > frame.clientWidth + 1, pushers };
      });
      expect(result.pushers).toEqual([]);
      expect(result.panelScrolls).toBe(false);
    });
  }

  test("provider names and tags never break mid-word at 280px", async ({ page }) => {
    await openPanel(page, "settings", "dark", 280);
    const offenders = await page.evaluate(() => {
      const frame = document.getElementById("comu-harness-frame");
      if (!frame) return [];
      const bad: string[] = [];
      for (const el of frame.querySelectorAll<HTMLElement>("h2, h3, span, label, button")) {
        const style = getComputedStyle(el);
        if (style.overflowWrap === "anywhere" || style.wordBreak === "break-all") {
          bad.push(`${el.tagName.toLowerCase()}: ${el.textContent?.slice(0, 40)}`);
        }
      }
      return bad;
    });
    // A provider message may contain a URL; nothing else in settings may break inside a word.
    expect(offenders.filter(o => !/Reachable|Could not connect/.test(o))).toEqual([]);
  });

  test("no text is broken mid-word at 280px", async ({ page }) => {
    await openPanel(page, "approval", "dark", 280);
    // overflow-wrap: anywhere is only acceptable on content we cannot control (paths, diffs).
    // Labels and status text must never use it.
    const offenders = await page.evaluate(() => {
      const frame = document.getElementById("comu-harness-frame");
      if (!frame) return [];
      const out: string[] = [];
      for (const el of frame.querySelectorAll<HTMLElement>("button, select, label, h1, h2, h3")) {
        const style = getComputedStyle(el);
        if (style.overflowWrap === "anywhere" || style.wordBreak === "break-all") {
          out.push(`${el.tagName.toLowerCase()}: ${el.textContent?.slice(0, 40)}`);
        }
      }
      return out;
    });
    expect(offenders).toEqual([]);
  });

  test("the panel carries no shipped debug bar", async ({ page }) => {
    await openPanel(page, "running", "dark", 400);
    const text = (await page.locator("#comu-harness-frame").innerText()).toLowerCase();
    expect(text).not.toContain("comu boot");
    expect(text).not.toContain("html ✓");
  });
});
