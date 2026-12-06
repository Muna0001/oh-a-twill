// Picture v3 (docs/briefs/picture-v3.md): row density, and photos of weavings ("This is a
// photo of a weaving", the suggested count and "Use these"). Every browser, phone and desktop.
import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';

import { FLOWER, VIEWPORTS, assertNoErrors, assertNoHorizontalOverflow, browsers, closeBrowsers, newPictureProject, openApp, png, press, tab, visibleTestId } from './lib.mjs';

const T = { timeout: 120_000 };

/**
 * A photo of a weft-faced weaving, imitated (the engine's `wovenTexture` test image):
 * oval bumps one warp wide over every other warp, the next row's over the warps between,
 * lit on top and shaded below; an orange field with a green block and a two-row cream band; light
 * falling off to the bottom right.
 */
function wovenPng(W, H, warps, rowsPerWarp) {
  const p = W / warps;
  const q = p / rowsPerWarp;
  const rows = Math.floor(H / q);
  let seed = 20261206;
  const rnd = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
  const jitter = Array.from({ length: 4096 }, () => 0.9 + rnd() * 0.2);
  const ORANGE = [205, 118, 80];
  const GREEN = [98, 140, 76];
  const CREAM = [234, 222, 200];
  const colourAt = (u, v) => (v > 0.06 && v < 0.06 + 2.2 / rows ? CREAM : u > 0.3 && u < 0.7 && v > 0.3 && v < 0.85 ? GREEN : ORANGE);
  return png(W, H, (x, y) => {
    const ry = y / q;
    const ux = x / p;
    let best = Infinity;
    let bu = 0;
    let bv = 0;
    let fy = 0;
    let id = 0;
    for (let r = Math.floor(ry) - 1; r <= Math.floor(ry) + 1; r++) {
      const shift = ((r % 2) + 2) % 2;
      const k = Math.round((ux - shift - 0.5) / 2);
      for (let kk = k - 1; kk <= k + 1; kk++) {
        const cx = kk * 2 + shift + 0.5;
        const dx = (ux - cx) / 0.62;
        const dy = (ry - (r + 0.5)) / 0.85;
        const d = dx * dx + dy * dy;
        if (d < best) [best, bu, bv, fy, id] = [d, cx / warps, (r + 0.5) / rows, dy, r * 131 + kk * 7];
      }
    }
    const c = colourAt(Math.min(1, Math.max(0, bu)), Math.min(1, Math.max(0, bv)));
    const shade = best <= 1 ? (0.95 - 0.3 * fy - 0.25 * best) * jitter[id & 4095] : 0.5;
    const light = 1.15 - 0.3 * (0.5 * (x / W) + 0.5 * (y / H));
    return c.map((ch) => Math.max(0, Math.min(255, Math.round(ch * shade * light + (rnd() - 0.5) * 8))));
  });
}

/** 20 warps across, 2 rows in the width of a warp: 53 rows down 640 px. */
const WOVEN = { name: 'weaving.png', mimeType: 'image/png', buffer: wovenPng(480, 640, 20, 2) };

const sizeLine = async (page) => {
  const m = (await page.locator('#root').innerText()).match(/(\d+) warps by (\d+) rows/);
  return { W: Number(m[1]), H: Number(m[2]) };
};
const waitForSize = (page, W, H) => page.getByText(new RegExp(`^${W} warps by ${H} rows`)).locator('visible=true').first().waitFor({ timeout: 20000 });
const previewBox = async (page) => visibleTestId(page, 'picture-preview').boundingBox();

const list = await browsers();
after(closeBrowsers);

for (const { name, browser } of list) {
  describe(`picture v3 in ${name}`, () => {
    for (const vp of VIEWPORTS) {
      it(`${vp.name}: row density changes the row count and the shape of the preview`, T, async () => {
        const { page, errors, context } = await openApp(browser, vp);
        await newPictureProject(page, FLOWER);
        // New pictures: 1.5 rows per warp width. The flower is 240 x 300: 24 x 300/240 x 1.5 = 45 rows.
        await waitForSize(page, 24, 45);
        const density = page.getByRole('radio', { name: 'Medium, 1.5 rows per warp width' }).locator('visible=true').first();
        assert.equal(await density.getAttribute('aria-checked'), 'true');
        // Auto rows keep the piece's shape (the picture's): cells are 1/1.5 as tall as wide.
        let box = await previewBox(page);
        assert.ok(Math.abs(box.height / box.width - 1.25) < 0.05, JSON.stringify(box));
        await page.getByRole('radio', { name: 'Packed, 2 rows per warp width' }).locator('visible=true').first().click();
        await waitForSize(page, 24, 60);
        await page.getByRole('radio', { name: 'Square, 1 row per warp width' }).locator('visible=true').first().click();
        await waitForSize(page, 24, 30);
        box = await previewBox(page);
        assert.ok(Math.abs(box.height / box.width - 1.25) < 0.05, JSON.stringify(box));
        // With the rows set by hand, the density changes the shape: 30 rows packed 2 to a warp is half as tall.
        await page.getByRole('radio', { name: 'Packed, 2 rows per warp width' }).locator('visible=true').first().click();
        await waitForSize(page, 24, 60);
        const rowsField = page.getByRole('textbox', { name: 'Rows', exact: true }).locator('visible=true').first();
        await rowsField.fill('30');
        await rowsField.press('Enter');
        await waitForSize(page, 24, 30);
        await page.waitForFunction(() => {
          const el = [...document.querySelectorAll('[data-testid="picture-preview"]')].find((e) => e.offsetParent);
          const r = el?.getBoundingClientRect();
          return r && Math.abs(r.height / r.width - 0.625) < 0.05;
        });
        await assertNoHorizontalOverflow(page, 'picture v3 density');
        assertNoErrors(errors, 'picture v3 density');
        await context.close();
      });

      it(`${vp.name}: a photo of a weaving: offered weaving mode, then "Use these" sets the warps and rows`, T, async () => {
        const { page, errors, context } = await openApp(browser, vp);
        await tab(page, 'Projects');
        await press(page, 'New from picture');
        await visibleTestId(page, 'picture-add').waitFor();
        const [chooser] = await Promise.all([page.waitForEvent('filechooser'), press(page, 'Choose a picture')]);
        await chooser.setFiles(WOVEN);
        await visibleTestId(page, 'picture-crop').waitFor({ timeout: 20000 });
        // The thread texture is noticed and weaving mode offered, but not switched on.
        await visibleTestId(page, 'picture-weaving-offer').waitFor({ timeout: 20000 });
        const toggle = visibleTestId(page, 'picture-weaving-toggle');
        assert.equal(await toggle.getAttribute('aria-checked'), 'false');
        await visibleTestId(page, 'picture-weaving-offer-use').click();
        assert.equal(await toggle.getAttribute('aria-checked'), 'true');
        await visibleTestId(page, 'picture-crop-whole').click();
        const line = visibleTestId(page, 'picture-threads-line');
        await line.waitFor({ timeout: 30000 });
        const m = (await line.innerText()).match(/This looks like about (\d+) warps and (\d+) rows\./);
        assert.ok(m, await line.innerText());
        const [N, M] = [Number(m[1]), Number(m[2])];
        assert.ok(Math.abs(N - 20) <= 1, `warps ${N}`);
        assert.ok(Math.abs(M - 53) <= 3, `rows ${M}`);
        assert.match(await visibleTestId(page, 'picture-threads').innerText(), /We counted the bumps in the yarn/);
        // Only offered: the project is still at its own warps.
        assert.equal((await sizeLine(page)).W, 24);
        await visibleTestId(page, 'picture-threads-use').click();
        await waitForSize(page, N, M);
        await page.getByText(`Your picture will be ${N} squares wide`).locator('visible=true').first().waitFor();
        assert.equal(await page.locator('[data-testid="picture-threads"]:visible').count(), 0);
        // Weaving mode reads the yarns: no "close-up photo of fabric" warning.
        assert.doesNotMatch(await page.locator('#root').innerText(), /close-up photo of fabric/);
        await assertNoHorizontalOverflow(page, 'picture v3 weaving');
        assertNoErrors(errors, 'picture v3 weaving');
        await context.close();
      });
    }
  });
}
