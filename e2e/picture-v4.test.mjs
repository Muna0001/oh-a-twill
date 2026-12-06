// Picture v4 (docs/briefs/picture-v4.md): a photo of patterned cloth in weaving mode. The
// repeating pattern is found, every repeat in the preview is woven the same, and
// "Use N warps" sets N. Every browser, phone and desktop.
import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';

import { VIEWPORTS, assertNoErrors, assertNoHorizontalOverflow, browsers, closeBrowsers, openApp, png, press, tab, visibleTestId } from './lib.mjs';

const T = { timeout: 120_000 };

/**
 * A close-up photo of diamond-patterned cloth, imitated (the engine's `floatLattice` test
 * image): a gold ground of fine ribs, pink weft floats in a brick pattern where the motif is
 * pink (diamond outlines with a small diamond in each, every other row of repeats offset by
 * half), each repeat shifted a little, light falling off, noise.
 */
function diamondsPng(W = 480, H = 456, P = 224, Q = 252) {
  const [fw, fh] = [16, 9];
  const GROUND = [176, 132, 52];
  const FLOAT = [226, 76, 92];
  let seed = 20261207;
  const rnd = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
  const shift = Array.from({ length: 64 * 64 * 2 }, () => (rnd() * 2 - 1) * 3);
  const motif = (u, v) => {
    const d = Math.abs(u - 0.5) + Math.abs(v - 0.5);
    return Math.abs(d - 0.5) < 0.07 || d < 0.13 || d > 0.87;
  };
  const frac = (t) => ((t % 1) + 1) % 1;
  return png(W, H, (x, y) => {
    const s = ((Math.floor(y / Q) & 63) * 64 + (Math.floor(x / P) & 63)) * 2;
    const jx = x - shift[s];
    const jy = y - shift[s + 1];
    const row = Math.floor(jy / fh);
    const off = row % 2 ? fw / 2 : 0;
    const fcx = Math.floor((jx - off) / fw) * fw + off + fw / 2;
    const fcy = row * fh + fh / 2;
    const dx = (jx - fcx) / (fw * 0.56);
    const dy = (jy - fcy) / (fh * 0.56);
    const inFloat = dx * dx + dy * dy <= 1 && motif(frac(fcx / P), frac(fcy / Q));
    const c = inFloat ? FLOAT : GROUND;
    const shade = inFloat ? 1.02 - 0.22 * dy - 0.18 * (dx * dx + dy * dy) : 0.82 + 0.16 * Math.sin((2 * Math.PI * y) / 4);
    const light = 1.12 - 0.28 * (0.5 * (x / W) + 0.5 * (y / H));
    return c.map((ch) => Math.max(0, Math.min(255, Math.round(ch * shade * light + (rnd() - 0.5) * 14))));
  });
}

const DIAMONDS = { name: 'diamonds.png', mimeType: 'image/png', buffer: diamondsPng() };

const sizeLine = async (page) => {
  const m = (await page.locator('#root').innerText()).match(/(\d+) warps by (\d+) rows/);
  return { W: Number(m[1]), H: Number(m[2]) };
};

/** The preview's cells, read from its drawing: one fill per cell, top row first. */
async function previewGrid(page, W, H) {
  return page.evaluate(
    ([W, H]) => {
      const el = [...document.querySelectorAll('[data-testid="picture-preview"]')].find((e) => e.offsetParent);
      const box = el.getBoundingClientRect();
      const cw = box.width / W;
      const ch = box.height / H;
      const grid = Array.from({ length: H }, () => Array(W).fill(null));
      for (const r of el.querySelectorAll('rect')) {
        const b = r.getBoundingClientRect();
        const x0 = Math.round((b.left - box.left) / cw);
        const y0 = Math.round((b.top - box.top) / ch);
        const n = Math.round(b.width / cw);
        const h = Math.round(b.height / ch);
        for (let y = y0; y < y0 + h && y < H; y++) for (let x = x0; x < x0 + n && x < W; x++) if (y >= 0 && x >= 0) grid[y][x] = r.getAttribute('fill');
      }
      return grid;
    },
    [W, H],
  );
}

/** The smallest number of rows after which the grid repeats (null if it never does in 2/3 of its height). */
function rowPeriod(grid) {
  const H = grid.length;
  for (let m = 2; m <= Math.floor((H * 2) / 3); m++) {
    let same = true;
    for (let y = 0; y + m < H && same; y++) same = grid[y].join() === grid[y + m].join();
    if (same) return m;
  }
  return null;
}

async function assertRepeatsIdentical(page, n, where) {
  const { W, H } = await sizeLine(page);
  const grid = await previewGrid(page, W, H);
  assert.ok(grid.every((row) => row.every((c) => c)), `${where}: every cell drawn`);
  assert.ok(new Set(grid.flat()).size >= 2, `${where}: two colors`);
  for (let y = 0; y < H; y++) for (let x = 0; x + n < W; x++) assert.equal(grid[y][x], grid[y][x + n], `${where}: cell ${x},${y} and ${x + n},${y}`);
  const m = rowPeriod(grid);
  assert.ok(m, `${where}: the rows repeat`);
  return { W, H, m };
}

const list = await browsers();
after(closeBrowsers);

for (const { name, browser } of list) {
  describe(`picture v4 in ${name}`, () => {
    for (const vp of VIEWPORTS) {
      it(`${vp.name}: patterned cloth: the repeat is found, every repeat is the same, and "Use N warps" sets N`, T, async () => {
        const { page, errors, context } = await openApp(browser, vp);
        await tab(page, 'Projects');
        await press(page, 'New from picture');
        await visibleTestId(page, 'picture-add').waitFor();
        const [chooser] = await Promise.all([page.waitForEvent('filechooser'), press(page, 'Choose a picture')]);
        await chooser.setFiles(DIAMONDS);
        await visibleTestId(page, 'picture-crop').waitFor({ timeout: 20000 });
        const toggle = visibleTestId(page, 'picture-weaving-toggle');
        if ((await toggle.getAttribute('aria-checked')) !== 'true') await toggle.click();
        assert.equal(await toggle.getAttribute('aria-checked'), 'true');
        await visibleTestId(page, 'picture-crop-whole').click();

        // The card: about 2 repeats each way, every one woven the same, mirrored.
        const line = visibleTestId(page, 'picture-repeat-line');
        await line.waitFor({ timeout: 30000 });
        assert.equal(await line.innerText(), 'We found a repeating pattern: 2 across, 2 up. Every repeat is woven the same.');
        await visibleTestId(page, 'picture-repeat-mirrored').waitFor();
        assert.equal(await visibleTestId(page, 'picture-repeat-toggle').getAttribute('aria-checked'), 'true');
        // The thread count (it counts floats) would contradict the repeat chips: hidden while on.
        assert.equal(await page.locator('[data-testid="picture-threads"]:visible').count(), 0);

        // At 24 warps, two repeats of 12.
        await page.getByText(/^24 warps by/).locator('visible=true').first().waitFor({ timeout: 20000 });
        const first = await assertRepeatsIdentical(page, 12, '24 warps');
        assert.ok(first.H >= first.m * 1.5, `24 warps: ${first.H} rows, repeat ${first.m}`);

        // The chips: whole repeats, nearest first, not the current count.
        const chips = page.locator('[data-testid^="picture-repeat-warps-"]:visible');
        const count = await chips.count();
        assert.ok(count >= 1 && count <= 3, `${count} chips`);
        assert.equal(await page.locator('[data-testid="picture-repeat-warps-24"]:visible').count(), 0);
        const label = await chips.first().innerText();
        const m = label.match(/^Use (\d+) warps \((\d+) repeats? of (\d+)\)$/);
        assert.ok(m, label);
        const [N, k, n] = [Number(m[1]), Number(m[2]), Number(m[3])];
        assert.equal(k * n, N);
        await chips.first().click();
        await page.getByText(new RegExp(`^${N} warps by`)).locator('visible=true').first().waitFor({ timeout: 20000 });
        await page.locator('[data-testid="picture-repeat-line"]:visible').first().waitFor({ timeout: 20000 });
        await assertRepeatsIdentical(page, n, `${N} warps`);
        assert.equal(await page.locator(`[data-testid="picture-repeat-warps-${N}"]:visible`).count(), 0);

        // Off: each cell read on its own again; the finding stays, the chips go.
        await visibleTestId(page, 'picture-repeat-toggle').click();
        await page.getByText('We found a repeating pattern: 2 across, 2 up.', { exact: true }).locator('visible=true').first().waitFor({ timeout: 20000 });
        assert.equal(await page.locator('[data-testid^="picture-repeat-warps-"]:visible').count(), 0);
        assert.equal((await sizeLine(page)).W, N);
        await visibleTestId(page, 'picture-threads-line').waitFor({ timeout: 20000 });

        await assertNoHorizontalOverflow(page, 'picture v4');
        assertNoErrors(errors, 'picture v4');
        await context.close();
      });
    }
  });
}
