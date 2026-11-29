/**
 * Rasterises the brand sources that have to ship as PNG.
 *
 *   node brand/render.mjs
 *
 * The SVGs in this folder are the sources; nothing here is drawn by hand in a raster editor. The
 * VS Code Marketplace needs a PNG icon, so the tile is rendered at 256px from comu-tile.svg.
 * Uses the Playwright that apps/webview already depends on.
 */
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const require = createRequire(join(root, "apps/webview/package.json"));
const { chromium } = require("@playwright/test");

const jobs = [{ source: "comu-tile.svg", out: join(root, "apps/vscode-extension/resources/icon.png"), size: 256 }];

const browser = await chromium.launch();
try {
  for (const job of jobs) {
    const svg = readFileSync(join(here, job.source), "utf8");
    const page = await browser.newPage({ viewport: { width: job.size, height: job.size }, deviceScaleFactor: 1 });
    await page.setContent(
      `<!doctype html><style>html,body{margin:0;background:transparent}svg{display:block;width:${job.size}px;height:${job.size}px}</style>${svg}`
    );
    await page.screenshot({ path: job.out, omitBackground: true, clip: { x: 0, y: 0, width: job.size, height: job.size } });
    await page.close();
    console.log(`${job.source} -> ${job.out}`);
  }
} finally {
  await browser.close();
}
