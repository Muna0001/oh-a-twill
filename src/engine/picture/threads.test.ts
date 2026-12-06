import {
  analyzePicture,
  autoRows,
  deltaE,
  displayColors,
  estimateThreads,
  fitPalette,
  preparePicture,
  rgbToOklab,
  snapDensity,
  suggestWeavingCrop,
  THREADS,
  type PictureModel,
} from './index';
import { makePixels } from './testPixels';
import { toSource, wovenPhoto, wovenTexture, WEFT, type TestImage } from './testImages';

// Picture v3: photos of weavings (thread counting, weaving mode, the suggested crop).

const lab = (rgb: readonly number[]) => rgbToOklab([rgb[0], rgb[1], rgb[2]]);
const codes = (a: { reasons: { code: string }[] }) => a.reasons.map((r) => r.code);
const paletteDisplay = (m: PictureModel) => {
  const d = displayColors(m);
  return Array.from({ length: m.K }, (_, c) => Array.from(d.subarray(c * 3, c * 3 + 3)));
};
/** How many palette colours lie within `tol` (ΔE_OK) of a yarn colour. */
const near = (m: PictureModel, rgb: readonly number[], tol = 0.08) => paletteDisplay(m).filter((c) => deltaE(c, lab(rgb)) < tol).length;
const flower = (): TestImage => ({ W: 480, H: 620, px: makePixels('flower', 480, 620) });

describe('estimateThreads', () => {
  // Weft-faced bump grids (two colour blocks, a cream band, light falling off) at a 1024 px size.
  const cases: [number, number][] = [
    [24, 1.5],
    [20, 1],
    [30, 2],
    [16, 1.5],
    [40, 2],
  ];
  test.each(cases)('recovers %i warps at %f rows per warp', (warps, rowsPerWarp) => {
    const img = wovenTexture({ W: 768, H: 1024, warps, rowsPerWarp });
    const e = estimateThreads(img.px, img.W, img.H);
    expect(e.confidence).toBeGreaterThanOrEqual(THREADS.minConfidence);
    expect(Math.abs(e.warps! - warps)).toBeLessThanOrEqual(1);
    expect(Math.abs(e.rowsPerWarpRaw! - rowsPerWarp)).toBeLessThanOrEqual(0.2);
    expect(e.rowsPerWarp).toBe(rowsPerWarp);
    const rows = Math.floor(1024 / (768 / warps / rowsPerWarp));
    expect(Math.abs(e.rows! - rows) / rows).toBeLessThan(0.05);
  });

  test('counts inside a crop: the panel of a photo with a background and a fringe', () => {
    const panel = { x: 0.15, y: 0.1, w: 0.7, h: 0.55 };
    const img = wovenTexture({ W: 600, H: 800, panel, warps: 24, rowsPerWarp: 1.5, fringe: true });
    const e = estimateThreads(img.px, img.W, img.H, panel);
    expect(Math.abs(e.warps! - 24)).toBeLessThanOrEqual(1);
    expect(e.rowsPerWarp).toBe(1.5);
  });

  test('says nothing about flat artwork or noise', () => {
    const f = flower();
    const a = estimateThreads(f.px, f.W, f.H);
    expect(a.warps).toBeNull();
    expect(a.rows).toBeNull();
    expect(a.confidence).toBeLessThan(THREADS.minConfidence);
    let seed = 7;
    const noise = new Float32Array(512 * 512 * 3).map(() => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return (seed / 0x7fffffff) * 255;
    });
    expect(estimateThreads(noise, 512, 512).warps).toBeNull();
  });

  test('is deterministic', () => {
    const img = wovenTexture({ W: 480, H: 640, warps: 24 });
    expect(estimateThreads(img.px, img.W, img.H)).toEqual(estimateThreads(img.px, img.W, img.H));
  });

  test('takes under 300 ms for a 1024 px picture', () => {
    const img = wovenTexture({ W: 768, H: 1024, warps: 24 });
    const t0 = performance.now();
    estimateThreads(img.px, img.W, img.H);
    expect(performance.now() - t0).toBeLessThan(300);
  });

  test('snaps the ratio to the row density settings', () => {
    expect(snapDensity(0.8)).toBe(1);
    expect(snapDensity(1.1)).toBe(1);
    expect(snapDensity(1.2)).toBe(1.25);
    expect(snapDensity(1.3)).toBe(1.25);
    expect(snapDensity(1.4)).toBe(1.5);
    expect(snapDensity(1.8)).toBe(2);
    expect(snapDensity(2.6)).toBe(2);
  });
});

describe('suggestWeavingCrop', () => {
  const panel = { x: 0.15, y: 0.1, w: 0.7, h: 0.55 };
  const img = wovenTexture({ W: 600, H: 800, panel, warps: 24, rowsPerWarp: 1.5, fringe: true });

  test('finds the woven panel and leaves out the fringe', () => {
    const s = suggestWeavingCrop(img.px, img.W, img.H);
    expect(s.confidence).toBeGreaterThanOrEqual(THREADS.cropConfidence);
    const c = s.crop!;
    expect(c).not.toBeNull();
    // Mostly the panel (intersection over union), and not much of the fringe below it.
    const ix = Math.max(0, Math.min(c.x + c.w, panel.x + panel.w) - Math.max(c.x, panel.x));
    const iy = Math.max(0, Math.min(c.y + c.h, panel.y + panel.h) - Math.max(c.y, panel.y));
    const inter = ix * iy;
    expect(inter / (c.w * c.h + panel.w * panel.h - inter)).toBeGreaterThan(0.6);
    expect(c.y + c.h).toBeLessThan(panel.y + panel.h + 0.05);
    expect(s.threads.warps).not.toBeNull();
  });

  // Each edge of the suggestion lands on the panel's woven edge (within 3% of the picture).
  test.each([
    [{ x: 0.15, y: 0.1, w: 0.7, h: 0.55 }, true],
    [{ x: 0.1, y: 0.2, w: 0.6, h: 0.5 }, true],
    [{ x: 0.2, y: 0.15, w: 0.6, h: 0.6 }, false],
    [{ x: 0.25, y: 0.3, w: 0.5, h: 0.4 }, true],
  ])('puts each edge on the woven edge of %o (fringe %s)', (p, fringe) => {
    const t = wovenTexture({ W: 600, H: 800, panel: p, warps: 24, rowsPerWarp: 1.5, fringe });
    const c = suggestWeavingCrop(t.px, t.W, t.H).crop!;
    expect(c).not.toBeNull();
    expect(Math.abs(c.x - p.x)).toBeLessThan(0.03);
    expect(Math.abs(c.x + c.w - (p.x + p.w))).toBeLessThan(0.03);
    expect(Math.abs(c.y - p.y)).toBeLessThan(0.03);
    expect(Math.abs(c.y + c.h - (p.y + p.h))).toBeLessThan(0.03);
  });

  test('offers nothing on a flat picture', () => {
    const f = flower();
    const s = suggestWeavingCrop(f.px, f.W, f.H);
    expect(s.crop).toBeNull();
    expect(s.confidence).toBeLessThan(THREADS.cropConfidence);
  });

  test('is deterministic', () => {
    expect(suggestWeavingCrop(img.px, img.W, img.H)).toEqual(suggestWeavingCrop(img.px, img.W, img.H));
  });
});

describe('weaving mode', () => {
  const woven = toSource(wovenTexture({ W: 600, H: 800, warps: 24, rowsPerWarp: 1.5 }));
  const fit = (src: TestImage, k: number, weaving: boolean) => fitPalette(preparePicture(src.px, src.W, src.H, { weaving }), k);
  const analyzeAt = (m: PictureModel, warps: number, rowsPerWarp: number) =>
    analyzePicture(m, { warps, rows: autoRows(warps, m.prepared.W, m.prepared.H, rowsPerWarp), autoRows: true, tidy: true, rowsPerWarp });

  test('merges the lit and shaded sides of a yarn, and keeps the small cream yarn', () => {
    // Picture mode spends a colour on the shaded orange and drops the cream (1.5% of the picture).
    const picture = fit(woven, 3, false);
    expect(near(picture, WEFT.cream)).toBe(0);
    // Weaving mode: one orange, one green, and the cream.
    const weaving = fit(woven, 3, true);
    expect(near(weaving, WEFT.orange, 0.1)).toBe(1);
    expect(near(weaving, WEFT.green, 0.1)).toBe(1);
    expect(near(weaving, WEFT.cream)).toBe(1);
    // Asked for one more colour, it finds no real fourth yarn: the near duplicate is merged.
    const four = fit(woven, 4, true);
    expect(four.K).toBe(3);
  });

  test('display colours are the yarns in true lightness (not the down-weighted clustering space)', () => {
    const m = fit(woven, 3, true);
    const cream = paletteDisplay(m).find((c) => deltaE(c, lab(WEFT.cream)) < 0.08)!;
    // Clustering halves L; the swatch does not (the cream yarn is L 0.9, lit unevenly).
    expect(cream[0]).toBeGreaterThan(0.75);
    expect(m.centroids[0]).toBeLessThan(0.6);
  });

  test('does not raise textured-photo on the woven synthetic, and rates it well', () => {
    const a = analyzeAt(fit(woven, 3, true), 24, 1.5);
    expect(codes(a)).not.toContain('textured-photo');
    expect(a.level).toBe('good');
  });

  test('picture mode still raises textured-photo on the picture-v2 woven photo (b)', () => {
    const src = toSource(wovenPhoto());
    expect(codes(analyzeAt(fit(src, 4, false), 24, 1))).toContain('textured-photo');
    expect(codes(analyzeAt(fit(src, 4, true), 24, 1))).not.toContain('textured-photo');
  });

  test('is deterministic', () => {
    const a = fit(woven, 4, true);
    const b = fit(woven, 4, true);
    expect(a.counts).toEqual(b.counts);
    expect(Array.from(a.centroids)).toEqual(Array.from(b.centroids));
    expect(Array.from(displayColors(a))).toEqual(Array.from(displayColors(b)));
    expect(a.prepared.threads).toEqual(b.prepared.threads);
  });

  test('the prepared picture carries the thread estimate', () => {
    const p = preparePicture(woven.px, woven.W, woven.H, { weaving: true });
    expect(p.weaving).toBe(true);
    expect(p.threads?.warps).not.toBeNull();
    expect(Math.abs(p.threads!.warps! - 24)).toBeLessThanOrEqual(1);
  });
});
