import { LIMITS } from '../types';
import {
  analyzePicture,
  ANALYSIS,
  autoRows,
  deltaE,
  displayColors,
  fitPalette,
  gridFromModel,
  oklabToRgb,
  preparePicture,
  quantizeV2,
  rgbToOklab,
  scoreAt,
  sourceSize,
  V2,
  voteGrid,
  type PictureModel,
} from './index';
import { makePixels } from './testPixels';
import { checkerboard, lowContrast, toSource, wovenPhoto, WOVEN, type TestImage } from './testImages';

/** A model with a hand-made label map (no fitting), for the vote tests. */
function handModel(labels: number[], W: number, H: number, colors: number[][], dominant = 0): PictureModel {
  const lab = new Float32Array(W * H * 3);
  const centroids = Float32Array.from(colors.flatMap((c) => rgbToOklab(c)));
  return {
    prepared: { W, H, lab, rawL: new Float32Array(W * H), flat: new Uint8Array(W * H), lightingCorrected: false, lightRange: 0 },
    k: colors.length,
    centroids,
    K: colors.length,
    dominant,
    mergedColors: 0,
    counts: colors.map((_, c) => labels.filter((l) => l === c).length),
    scores: new Map(),
    labels: Uint8Array.from(labels),
  };
}

/** A flat two-colour model whose score cache says `at24` at 24 x 24 and `at28` at 28 x 28 (tidy). */
function handScored(at24: number, at28: number): PictureModel {
  const m = handModel(new Array(16).fill(0).map((_, i) => i % 2), 4, 4, [[0, 0, 0], [255, 255, 255]]);
  m.scores.set('24x24|1', at24);
  m.scores.set('28x28|1', at28);
  m.ideal = { W: 4, H: 4, labels: new Uint8Array(16) };
  return m;
}

const model = (img: TestImage, k = 4) => fitPalette(preparePicture(img.px, img.W, img.H), k);
const auto = (m: PictureModel, W: number) => autoRows(W, m.prepared.W, m.prepared.H);
const analyzeAt = (m: PictureModel, W: number) => analyzePicture(m, { warps: W, rows: auto(m, W), autoRows: true, tidy: true });
const codes = (a: { reasons: { code: string }[] }) => a.reasons.map((r) => r.code);
const paletteLab = (m: PictureModel) => Array.from({ length: m.K }, (_, c) => Array.from(m.centroids.subarray(c * 3, c * 3 + 3)));

describe('OKLab', () => {
  test('white, black and sRGB red match the published values', () => {
    const white = rgbToOklab([255, 255, 255]);
    expect(white[0]).toBeCloseTo(1, 4);
    expect(white[1]).toBeCloseTo(0, 4);
    expect(white[2]).toBeCloseTo(0, 4);
    expect(rgbToOklab([0, 0, 0])).toEqual([0, 0, 0]);
    const red = rgbToOklab([255, 0, 0]);
    expect(red[0]).toBeCloseTo(0.62796, 4);
    expect(red[1]).toBeCloseTo(0.22486, 4);
    expect(red[2]).toBeCloseTo(0.12585, 4);
  });

  test('round trips to sRGB', () => {
    for (const rgb of [
      [12, 200, 77],
      [255, 255, 255],
      [0, 0, 0],
      [128, 128, 128],
      [190, 140, 96],
    ]) {
      oklabToRgb(rgbToOklab(rgb)).forEach((v, i) => expect(v).toBeCloseTo(rgb[i], 3));
    }
  });

  test('ΔE is perceptual: pale blue and white are further apart than RGB suggests, relative to two greys', () => {
    expect(deltaE(rgbToOklab([0, 0, 0]), rgbToOklab([255, 255, 255]))).toBeCloseTo(1, 4);
    expect(deltaE(rgbToOklab([240, 240, 240]), rgbToOklab([200, 225, 240]))).toBeGreaterThan(0.04);
  });
});

describe('lighting correction', () => {
  /** One flat colour under a gradient: 1.3x at the top left down to 0.7x at the bottom right. */
  function litFlat(W: number, H: number, rgb: number[]): Float32Array {
    const px = new Float32Array(W * H * 3);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const light = 1.3 - 0.6 * (0.5 * (x / W) + 0.5 * (y / H));
        for (let c = 0; c < 3; c++) px[(y * W + x) * 3 + c] = Math.min(255, rgb[c] * light);
      }
    }
    return px;
  }
  /** Lightness range over the middle 96 % of pixels. */
  const spread = (lab: Float32Array) => {
    const Ls = Array.from({ length: lab.length / 3 }, (_, i) => lab[i * 3]).sort((x, y) => x - y);
    return Ls[Math.round(0.98 * (Ls.length - 1))] - Ls[Math.round(0.02 * (Ls.length - 1))];
  };

  test('a synthetic gradient becomes flat', () => {
    const W = 160;
    const H = 120;
    const px = litFlat(W, H, [150, 120, 90]);
    const raw = new Float32Array(W * H * 3);
    for (let i = 0; i < W * H; i++) raw.set(rgbToOklab([px[i * 3], px[i * 3 + 1], px[i * 3 + 2]]), i * 3);
    const p = preparePicture(px, W, H);
    expect(p.lightingCorrected).toBe(true);
    expect(p.lightRange).toBeGreaterThan(V2.lightThreshold);
    expect(spread(raw)).toBeGreaterThan(0.15);
    expect(spread(p.lab)).toBeLessThan(0.02);
  });

  test('even light is left alone', () => {
    const p = preparePicture(makePixels('flower', 120, 150), 120, 150);
    expect(p.lightingCorrected).toBe(false);
    expect(p.lightRange).toBeLessThan(V2.lightThreshold);
  });
});

describe('majority vote', () => {
  const tan = [190, 140, 96];
  const white = [240, 240, 236];
  const blue = [130, 176, 214];

  test('a speck of one sub-pixel loses to the other 15', () => {
    const labels = new Array(16).fill(0);
    labels[5] = 1;
    expect(Array.from(voteGrid(handModel(labels, 4, 4, [tan, white]), 1, 1, false))).toEqual([0]);
  });

  test('a two-way tie goes to the colour further from the dominant one', () => {
    // 8 tan and 8 white: white is further from tan (the dominant colour), so it wins.
    const half = [0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1, 1];
    expect(Array.from(voteGrid(handModel(half, 4, 4, [tan, white]), 1, 1, false))).toEqual([1]);
    // Blue and white tie with tan dominant elsewhere: white is further from tan than blue is.
    const labels = [2, 2, 1, 1, 2, 2, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0];
    expect(deltaE(rgbToOklab(white), rgbToOklab(tan))).toBeGreaterThan(deltaE(rgbToOklab(blue), rgbToOklab(tan)));
    expect(Array.from(voteGrid(handModel(labels, 4, 4, [tan, white, blue]), 1, 2, false))).toEqual([1, 0]);
  });

  test('a small bright feature survives where averaging would have dissolved it', () => {
    // 20 x 20 source, white dot of 5 x 5 at a cell's centre; 4 x 4 grid (5 x 5 source pixels per cell).
    const W = 20;
    const labels = Array.from({ length: W * W }, (_, i) => (Math.floor(i / W) >= 5 && Math.floor(i / W) < 10 && i % W >= 5 && i % W < 10 ? 1 : 0));
    const cells = Array.from(voteGrid(handModel(labels, W, W, [tan, white]), 4, 4, false));
    expect(cells[1 * 4 + 1]).toBe(1);
    expect(cells.filter((c) => c === 1)).toHaveLength(1);
  });

  test('cells cover at least one source pixel, even with more rows than source pixels', () => {
    const labels = [0, 1, 0, 1];
    expect(Array.from(voteGrid(handModel(labels, 2, 2, [tan, white]), 2, 6, false))).toEqual([0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1]);
  });
});

describe('palette', () => {
  /** Left half one colour, right half another. */
  function halves(a: number[], b: number[], W = 96, H = 64): TestImage {
    const px = new Float32Array(W * H * 3);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) px.set(x < W / 2 ? a : b, (y * W + x) * 3);
    return { W, H, px };
  }

  test(`colours closer than ΔE_OK ${V2.mergeDistance} are merged; further apart they are kept`, () => {
    const a = [150, 150, 150];
    const near = [158, 158, 158];
    const far = [175, 175, 175];
    const dNear = deltaE(rgbToOklab(a), rgbToOklab(near));
    const dFar = deltaE(rgbToOklab(a), rgbToOklab(far));
    expect(dNear).toBeLessThan(V2.mergeDistance);
    expect(dFar).toBeGreaterThan(V2.mergeDistance);
    const merged = model(halves(a, near), 2);
    expect(merged.K).toBe(1);
    expect(merged.mergedColors).toBe(1);
    const kept = model(halves(a, far), 2);
    expect(kept.K).toBe(2);
    expect(kept.mergedColors).toBe(0);
  });

  test('the palette can come out smaller than k, and the grid only lists colours it uses', () => {
    const m = model(halves([200, 40, 40], [40, 40, 200]), 6);
    expect(m.K).toBe(2);
    expect(m.mergedColors).toBe(4);
    const g = gridFromModel(m, 12, 8, true);
    expect(g.palette).toHaveLength(2);
    expect(g.palette.map((p) => p.count)).toEqual([48, 48]);
  });

  test('a small, clearly distinct colour beats a near-duplicate shade (the flower\u2019s yellow centre)', () => {
    // Cream field, a red band, two close greens (ΔE about 0.1) and a small yellow disc (~3 %).
    const W = 200;
    const H = 200;
    const cream = [244, 235, 213];
    const red = [214, 65, 83];
    const green = [81, 152, 81];
    const green2 = [63, 128, 72];
    const yellow = [242, 187, 49];
    expect(deltaE(rgbToOklab(green), rgbToOklab(green2))).toBeLessThan(0.12);
    const px = new Float32Array(W * H * 3);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        let c = cream;
        if (y < 40) c = red;
        else if (y >= 170 && x < 60) c = green;
        else if (y >= 170 && x >= 60 && x < 100) c = green2;
        if (Math.hypot(x - 140, y - 100) < 20) c = yellow;
        px.set(c, (y * W + x) * 3);
      }
    }
    const m = model({ W, H, px }, 4);
    const pal = paletteLab(m);
    const y0 = rgbToOklab(yellow);
    expect(Math.min(...pal.map((c) => deltaE(c, y0)))).toBeLessThan(0.05);
    const g = gridFromModel(m, 20, 20, true);
    const centre = g.palette[g.grid[10 * 20 + 14]];
    expect(centre.name).toMatch(/yellow/i);
    // At k = 3 the big colours stay: cream, red and a green.
    const three = paletteLab(model({ W, H, px }, 3));
    for (const want of [cream, red]) expect(Math.min(...three.map((c) => deltaE(c, rgbToOklab(want))))).toBeLessThan(0.05);
    expect(three.some((c) => c[1] < -0.05)).toBe(true);
  });

  test('is deterministic: same input, same output', () => {
    const img = toSource(wovenPhoto(480, 640), WOVEN.motif);
    const a = quantizeV2(img.px, img.W, img.H, 40, 40, 4, true);
    const b = quantizeV2(Float32Array.from(img.px), img.W, img.H, 40, 40, 4, true);
    expect(a).toStrictEqual(b);
  });
});

describe('analysis on the test images', () => {
  // The two woven-photo models take a moment to fit: build them once.
  const photo = wovenPhoto();
  const full = model(toSource(photo));
  const motif = model(toSource(photo, WOVEN.motif));
  const flower = model({ W: 480, H: 620, px: makePixels('flower', 480, 620) });

  test('(a) the flower is good at 24 warps, with no warnings', () => {
    const a = analyzeAt(flower, 24);
    expect(a.level).toBe('good');
    expect(a.score).toBeGreaterThanOrEqual(ANALYSIS.good);
    expect(a.recommendedWarps).toBe(24);
    expect(codes(a)).toEqual([]);
  });

  test('(b) the woven photo at 24 warps is poor and reads as a textured photo', () => {
    const a = analyzeAt(full, 24);
    expect(a.level).toBe('poor');
    expect(codes(a)).toContain('textured-photo');
    expect(codes(a)).toContain('uneven-light-corrected');
    expect(a.lightingCorrected).toBe(true);
  });

  test('(b) cropped to the motif, at the recommended warps it is at least rough, with the blue as its own colour', () => {
    const at24 = analyzeAt(motif, 24);
    expect(at24.level).not.toBe('good');
    expect(at24.recommendedWarps).not.toBeNull();
    const W = at24.recommendedWarps!;
    expect(codes(at24)).toContainEqual('too-detailed');
    expect(at24.reasons.find((r) => r.code === 'too-detailed')).toEqual({ code: 'too-detailed', warps: 24, recommendedWarps: W });
    const at = analyzeAt(motif, W);
    expect(at.level === 'good' || at.level === 'rough').toBe(true);
    // One tan, one white and one blue: the blue is its own colour, closest to the yarn's blue.
    const pal = paletteLab(motif);
    const blue = rgbToOklab(WOVEN.blue);
    const nearestToBlue = pal.reduce((best, c) => (deltaE(c, blue) < deltaE(best, blue) ? c : best));
    const others = pal.filter((c) => c !== nearestToBlue);
    expect(nearestToBlue[2]).toBeLessThan(-0.015); // b < 0: blue, not grey or tan
    for (const c of others) expect(deltaE(c, nearestToBlue)).toBeGreaterThan(V2.mergeDistance);
    const tans = pal.filter((c) => c[2] > 0.04);
    expect(tans).toHaveLength(1);
    const grid = gridFromModel(motif, W, auto(motif, W), true);
    expect(grid.palette.length).toBeGreaterThanOrEqual(3);
  });

  test('(b) the colour shown for a yarn is the yarn in the light, not its shadows', () => {
    const shown = displayColors(motif);
    const pal = paletteLab(motif);
    const blue = rgbToOklab(WOVEN.blue);
    const bi = pal.reduce((best, c, i) => (deltaE(c, blue) < deltaE(pal[best], blue) ? i : best), 0);
    const shownBlue = Array.from(shown.subarray(bi * 3, bi * 3 + 3));
    // Lighter than the centroid (which the shaded sides pull down), and nearer the yarn's blue.
    expect(shownBlue[0]).toBeGreaterThan(pal[bi][0]);
    expect(deltaE(shownBlue, blue)).toBeLessThan(deltaE(pal[bi], blue));
    for (let c = 0; c < motif.K; c++) expect(shown[c * 3]).toBeGreaterThanOrEqual(pal[c][0] - 1e-6);
    // The grid's palette uses the shown colours.
    const grid = gridFromModel(motif, 40, auto(motif, 40), true);
    const hexes = grid.palette.map((p) => p.hex);
    expect(hexes).toContain(oklabToRgb(shownBlue).map((v) => Math.round(v).toString(16).padStart(2, '0')).join('').replace(/^/, '#'));
  });

  test('(c) a low-contrast picture says so', () => {
    expect(codes(analyzeAt(model(toSource(lowContrast())), 24))).toContain('low-contrast');
  });

  test('(d) a fine checkerboard is too detailed for any frame loom', () => {
    const a = analyzeAt(model(toSource(checkerboard())), 24);
    expect(a.level).toBe('poor');
    expect(a.recommendedWarps).toBeNull();
    expect(codes(a)).toContain('too-detailed-for-loom');
    expect(codes(a)).not.toContain('too-detailed');
  });

  test('the recommendation is the fewest warps, from the current count in steps of 4, that reach the target', () => {
    expect(ANALYSIS.target).toBeGreaterThan(ANALYSIS.good);
    for (const start of [8, 10]) {
      const a = analyzeAt(flower, start);
      expect(a.level).not.toBe('good');
      const W = a.recommendedWarps!;
      expect(W).toBeGreaterThan(start);
      expect((W - start) % ANALYSIS.warpStep).toBe(0);
      expect(scoreAt(flower, W, auto(flower, W), true)).toBeGreaterThanOrEqual(ANALYSIS.target);
      expect(scoreAt(flower, W - ANALYSIS.warpStep, auto(flower, W - ANALYSIS.warpStep), true)).toBeLessThan(ANALYSIS.target);
    }
    // Already at the target: the current count.
    expect(analyzeAt(flower, 48).recommendedWarps).toBe(48);
  });

  test('good but under the target: a recommendation is computed, but "too-detailed" is not offered', () => {
    const m = handScored(0.76, 0.79);
    const a = analyzePicture(m, { warps: 24, rows: 24, autoRows: false, tidy: true });
    expect(a.level).toBe('good');
    expect(a.recommendedWarps).toBe(28);
    expect(codes(a)).not.toContain('too-detailed');
  });

  test('levels follow the thresholds', () => {
    for (const m of [flower, full, motif]) {
      for (const W of [16, 24, 60]) {
        const a = analyzeAt(m, W);
        expect(a.level).toBe(a.score >= ANALYSIS.good ? 'good' : a.score >= ANALYSIS.rough ? 'rough' : 'poor');
      }
    }
  });

  test('manual rows: trials keep the same rows-per-warp ratio', () => {
    const a = analyzePicture(flower, { warps: 8, rows: 20, autoRows: false, tidy: true });
    expect(a.recommendedWarps).not.toBeNull();
    expect(flower.scores.has(`${a.recommendedWarps}x${Math.round((20 * a.recommendedWarps!) / 8)}|1`)).toBe(true);
  });
});

describe('performance', () => {
  test('analysis, with the warp search, takes under 1.5 s for a 1024 px picture', () => {
    const img = wovenPhoto(768, 1024);
    const t0 = performance.now();
    const src = toSource(img);
    const m = model(src);
    const a = analyzeAt(m, 24);
    const ms = performance.now() - t0;
    expect(a.score).toBeGreaterThan(0);
    expect(ms).toBeLessThan(1500);
  });

  test('building at 120 x 400 takes under 1.5 s', () => {
    // A tall photo, so 400 rows is its natural shape, at the most colours.
    const img = wovenPhoto(300, 1000);
    const t0 = performance.now();
    const src = toSource(img);
    expect(src.W * src.H).toBeLessThanOrEqual(V2.sourceMaxPixels + 1000);
    const grid = gridFromModel(model(src, 8), LIMITS.warps.max, LIMITS.rows.max, true);
    const ms = performance.now() - t0;
    expect(grid.grid).toHaveLength(120 * 400);
    expect(ms).toBeLessThan(1500);
  });

  test('the source is 480 px wide, keeping the shape, and capped at about 200k pixels', () => {
    expect(sourceSize(1024, 768)).toEqual({ W: 480, H: 360 });
    // A portrait photo is over the cap: same shape, fewer pixels.
    const portrait = sourceSize(768, 1024);
    expect(portrait.W * portrait.H).toBeLessThanOrEqual(V2.sourceMaxPixels + 1000);
    expect(portrait.H / portrait.W).toBeCloseTo(4 / 3, 2);
    const tall = sourceSize(300, 1200);
    expect(tall.W * tall.H).toBeLessThanOrEqual(V2.sourceMaxPixels + 1000);
    expect(tall.H / tall.W).toBeCloseTo(4, 1);
  });
});
