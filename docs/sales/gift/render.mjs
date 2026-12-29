/*
 * Draws the gift of the first letter (D-105) from a brief: five pictures and two PDF pages.
 * Claude runs it in the chat, where Chromium and Playwright are installed:
 *
 *   NODE_PATH=$(npm root -g) node docs/sales/gift/render.mjs <brief.json> <folder for the files>
 *
 * A brief of a real company stays outside the repository: it names the client.
 */
import { mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const { chromium } = createRequire(import.meta.url)('playwright');

const here = dirname(fileURLToPath(import.meta.url));
const [briefFile, folder] = process.argv.slice(2).map((path) => resolve(path));
if (!briefFile || !folder) {
  process.stderr.write('Usage: node render.mjs <brief.json> <folder>\n');
  process.exit(1);
}

const brief = JSON.parse(readFileSync(briefFile, 'utf8'));
// Pictures are named next to the brief: the screenshot of today's site and the photo, if any.
for (const key of ['today', 'photo']) {
  if (brief[key]) brief[key] = pathToFileURL(resolve(dirname(briefFile), brief[key])).href;
}

const PICTURES = [
  ['1-home-page', 'desktop', 1600, 1000],
  ['2-phone-today-and-could-be', 'phones', 1600, 1000],
  ['3-post-tips', 'tips', 1080, 1350],
  ['4-post-service', 'offer', 1080, 1350],
  ['5-post-season', 'season', 1080, 1350],
];
const PAGES = [
  ['website-review', 'review'],
  ['how-we-can-work-together', 'terms'],
];

mkdirSync(folder, { recursive: true });
const browser = await chromium.launch();
try {
  const open = async (view, width, height) => {
    const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 2 });
    await page.addInitScript((data) => {
      globalThis.BRIEF = data;
    }, brief);
    await page.goto(`${pathToFileURL(join(here, 'gift.html')).href}?view=${view}`);
    await page.evaluate(() => globalThis.document.fonts.ready);
    return page;
  };
  for (const [file, view, width, height] of PICTURES) {
    const page = await open(view, width, height);
    await page.screenshot({ path: join(folder, `${file}.jpg`), type: 'jpeg', quality: 88 });
    // Words that do not fit their box are a mistake in the brief, not something to send.
    const cut = await page.evaluate(() => {
      const box = globalThis.document.querySelector('.canvas');
      return box.scrollWidth > box.clientWidth || box.scrollHeight > box.clientHeight;
    });
    process.stdout.write(`${file}.jpg${cut ? ' — the text does not fit, shorten it' : ''}\n`);
    await page.close();
  }
  for (const [file, view] of PAGES) {
    const page = await open(view, 816, 1056);
    await page.pdf({ path: join(folder, `${file}.pdf`), format: 'Letter', printBackground: true });
    process.stdout.write(`${file}.pdf\n`);
    await page.close();
  }
} finally {
  await browser.close();
}
