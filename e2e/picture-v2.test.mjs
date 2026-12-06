// Picture matching v2 (docs/briefs/picture-v2.md): the "How this will weave" card, the
// poor-picture gate, "Use {N} warps", and the crop step. Every browser, phone and desktop.
import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';

import {
  FLOWER,
  VIEWPORTS,
  assertNoErrors,
  assertNoHorizontalOverflow,
  browsers,
  closeBrowsers,
  newPictureProject,
  openApp,
  png,
  press,
  tab,
  visibleTestId,
} from './lib.mjs';

const T = { timeout: 120_000 };

/** A fine black and white checkerboard (3 px squares): more detail than any frame loom can weave. */
const CHECKER = { name: 'checker.png', mimeType: 'image/png', buffer: png(480, 480, (x, y) => (Math.floor(x / 3) + Math.floor(y / 3)) % 2 ? [250, 250, 250] : [20, 20, 20]) };

const warpsField = (page) => page.getByRole('textbox', { name: 'Number of warp threads' }).locator('visible=true').first();
const howText = async (page) => (await visibleTestId(page, 'picture-how').innerText()).replace(/\s+/g, ' ');

const list = await browsers();
after(closeBrowsers);

for (const { name, browser } of list) {
  describe(`picture v2 in ${name}`, () => {
    for (const vp of VIEWPORTS) {
      it(`${vp.name}: the flower gets a "Looks good" card and its row guide`, T, async () => {
        const { page, errors, context } = await openApp(browser, vp);
        await newPictureProject(page, FLOWER);
        await visibleTestId(page, 'picture-how').waitFor({ timeout: 20000 });
        const text = await howText(page);
        assert.match(text, /How this will weave/);
        assert.match(text, /Looks good/);
        assert.match(text, /Clear shapes at 24 warps\./);
        // The small yellow centre keeps its own yarn color at the default 4 colors.
        const palette = await page.getByRole('list', { name: 'Yarn colors' }).locator('visible=true').first().innerText();
        assert.match(palette, /(^|\n)Yellow(\n|$)/, palette);
        assert.equal(await page.locator('[data-testid="picture-use-warps"]:visible').count(), 0);
        assert.ok(await visibleTestId(page, 'picture-twining').isVisible());
        assert.ok(!(await visibleTestId(page, 'picture-next').isDisabled()));
        await assertNoHorizontalOverflow(page, 'picture v2 good');
        assertNoErrors(errors, 'picture v2 good');
        await context.close();
      });

      it(`${vp.name}: a fine checkerboard is poor: card shown, guide hidden until "Weave it anyway"`, T, async () => {
        const { page, errors, context } = await openApp(browser, vp);
        await newPictureProjectPoor(page);
        const text = await howText(page);
        assert.match(text, /This picture won’t weave well/);
        assert.match(text, /more fine detail than a frame loom can show, even at 120 warps/);
        assert.equal(await page.locator('[data-testid="picture-row-card"]:visible, [data-testid="picture-twining"]:visible').count(), 0);
        assert.ok(await visibleTestId(page, 'picture-next').isDisabled());
        await visibleTestId(page, 'picture-weave-anyway').click();
        await page.locator('[data-testid="picture-twining"]:visible, [data-testid="picture-row-card"]:visible').first().waitFor();
        assert.ok(!(await visibleTestId(page, 'picture-next').isDisabled()));
        // Remembered on the project: still open after a reload.
        await page.reload();
        await page.locator('[data-testid="picture-twining"]:visible, [data-testid="picture-row-card"]:visible').first().waitFor({ timeout: 20000 });
        assert.equal(await page.locator('[data-testid="picture-weave-anyway"]:visible').count(), 0);
        assertNoErrors(errors, 'picture v2 poor');
        await context.close();
      });

      it(`${vp.name}: "Use {N} warps" sets the warps to N`, T, async () => {
        const { page, errors, context } = await openApp(browser, vp);
        await newPictureProject(page, FLOWER);
        await visibleTestId(page, 'picture-how').waitFor({ timeout: 20000 });
        const field = warpsField(page);
        await field.fill('8');
        await field.press('Enter');
        const use = visibleTestId(page, 'picture-use-warps');
        await use.waitFor({ timeout: 20000 });
        const n = Number((await use.innerText()).match(/Use (\d+) warps/)[1]);
        assert.ok(n > 8 && (n - 8) % 4 === 0, `recommended ${n}`);
        await use.click();
        await page.waitForFunction(
          (want) => [...document.querySelectorAll('input')].some((i) => i.getAttribute('aria-label') === 'Number of warp threads' && i.offsetParent && i.value === String(want)),
          n,
        );
        await page.getByText(`Your picture will be ${n} squares wide`).locator('visible=true').first().waitFor();
        assertNoErrors(errors, 'picture v2 use warps');
        await context.close();
      });

      it(`${vp.name}: the crop step: drag a corner, "Use this area", rows follow the crop`, T, async () => {
        const { page, errors, context } = await openApp(browser, vp);
        await tab(page, 'Projects');
        await press(page, 'New from picture');
        await visibleTestId(page, 'picture-add').waitFor();
        const [chooser] = await Promise.all([page.waitForEvent('filechooser'), press(page, 'Choose a picture')]);
        await chooser.setFiles(FLOWER);
        await visibleTestId(page, 'picture-crop').waitFor({ timeout: 20000 });
        // Drag the bottom-right corner up and left: a smaller, wider box.
        const handle = visibleTestId(page, 'picture-crop-br');
        const box = await handle.boundingBox();
        const frame = await visibleTestId(page, 'picture-crop-frame').boundingBox();
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.mouse.down();
        await page.mouse.move(box.x + box.width / 2 - frame.width * 0.2, box.y + box.height / 2 - frame.height * 0.4, { steps: 8 });
        await page.mouse.up();
        const after = await visibleTestId(page, 'picture-crop-box').boundingBox();
        assert.ok(after.width < frame.width * 0.7 && after.height < frame.height * 0.5, JSON.stringify({ after, frame }));
        await visibleTestId(page, 'picture-crop-use').click();
        await page.locator('[data-testid="picture-twining"]:visible, [data-testid="picture-row-card"]:visible').first().waitFor({ timeout: 20000 });
        // The flower is 240 x 300: 45 rows at 24 warps, as new pictures pack 1.5 rows in the
        // width of a warp. A crop about 0.6 wide by 0.4 tall is wider than tall: under 24 x 1.5.
        const rows = Number((await page.locator('#root').innerText()).match(/24 warps by (\d+) rows/)[1]);
        assert.ok(rows < 36, `rows ${rows}`);
        // "Crop" next to "Use another" opens it again; "Use whole picture" goes back to the picture's shape.
        await visibleTestId(page, 'picture-crop-open').click();
        await visibleTestId(page, 'picture-crop-whole').click();
        await page.getByText(/24 warps by 45 rows/).locator('visible=true').first().waitFor({ timeout: 20000 });
        assertNoErrors(errors, 'picture v2 crop');
        await context.close();
      });
    }
  });
}

async function newPictureProjectPoor(page) {
  await tab(page, 'Projects');
  await press(page, 'New from picture');
  await visibleTestId(page, 'picture-add').waitFor();
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), press(page, 'Choose a picture')]);
  await chooser.setFiles(CHECKER);
  await visibleTestId(page, 'picture-crop-whole').click();
  await visibleTestId(page, 'picture-how').waitFor({ timeout: 30000 });
}
