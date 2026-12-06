import {
  analyzeRepeat,
  cleanMotif,
  deltaE,
  displayColors,
  findRepeat,
  fitPalette,
  preparePicture,
  REPEAT,
  repeatCells,
  repeatGrid,
  repeatOf,
  repeatWarpSuggestions,
  rgbToOklab,
  sourceLabels,
  tidyTile,
  type PictureModel,
  type RepeatModel,
} from './index';
import { makePixels } from './testPixels';
import { floatAt, floatLattice, floatMotif, FLOATS, lowContrast, toSource, wovenPhoto, wovenTexture, WOVEN, type FloatLatticeOptions, type TestImage } from './testImages';

// Picture v4: repeating patterns (find the lattice, fold one clean motif, weave it evenly).

const weavingModel = (img: TestImage, k = 4): PictureModel => fitPalette(preparePicture(img.px, img.W, img.H, { weaving: true }), k);

/** The palette cluster nearest the floats' pink. */
function pinkCluster(m: PictureModel): number {
  const D = displayColors(m);
  const pink = rgbToOklab([FLOATS.float[0], FLOATS.float[1], FLOATS.float[2]]);
  let best = 0;
  for (let c = 1; c < m.K; c++) if (deltaE([D[c * 3], D[c * 3 + 1], D[c * 3 + 2]], pink) < deltaE([D[best * 3], D[best * 3 + 1], D[best * 3 + 2]], pink)) best = c;
  return best;
}

/** A synthetic cloth as the media layer hands it over (resampled to the source size), with its model and repeat. */
function cloth(opts: FloatLatticeOptions = {}) {
  const big = floatLattice(opts);
  const img = toSource(big);
  const model = weavingModel(img);
  return { big, img, model, rep: repeatOf(model), scale: img.W / big.W };
}

/** 8-connected components of colour `c` in a tile that wraps round. */
function components(tile: Uint8Array, n: number, m: number, c: number): number {
  const seen = new Uint8Array(n * m);
  let count = 0;
  for (let s = 0; s < n * m; s++) {
    if (tile[s] !== c || seen[s]) continue;
    count++;
    const stack = [s];
    seen[s] = 1;
    while (stack.length) {
      const p = stack.pop() as number;
      const x = p % n;
      const y = (p - x) / n;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const q = ((y + dy + m) % m) * n + ((x + dx + n) % n);
          if (!seen[q] && tile[q] === c) {
            seen[q] = 1;
            stack.push(q);
          }
        }
      }
    }
  }
  return count;
}

/** Whether some mirror (left to right: `axis` 0) maps the wrapping tile exactly onto itself. */
function mirrored(tile: Uint8Array, n: number, m: number, axis: 0 | 1): boolean {
  const size = axis === 0 ? n : m;
  for (let k = 0; k < 2 * size; k++) {
    let ok = true;
    for (let j = 0; j < m && ok; j++) {
      for (let i = 0; i < n; i++) {
        const ii = axis === 0 ? (((k - i - 1) % n) + n) % n : i;
        const jj = axis === 1 ? (((k - j - 1) % m) + m) % m : j;
        if (tile[j * n + i] !== tile[jj * n + ii]) {
          ok = false;
          break;
        }
      }
    }
    if (ok) return true;
  }
  return false;
}

/** Random labels, K clusters (a fixed-seed generator). */
function noiseLabels(W: number, H: number, K: number, seed = 7): Uint8Array {
  let s = seed;
  return Uint8Array.from({ length: W * H }, () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return (s >>> 16) % K;
  });
}

describe('findRepeat', () => {
  const centred = cloth();
  const rectangular = cloth({ kind: 'rectangular', P: 144, Q: 126, W: 480, H: 400 });

  test('recovers a centred (diamond) lattice within 3%', () => {
    const lat = centred.rep!.lattice;
    expect(lat.kind).toBe('centred');
    expect(Math.abs(lat.width / (224 * centred.scale) - 1)).toBeLessThan(0.03);
    expect(Math.abs(lat.height / (252 * centred.scale) - 1)).toBeLessThan(0.03);
    // The shortest vectors: the half diagonals.
    expect(lat.a[0]).toBeCloseTo(lat.width / 2);
    expect(lat.a[1]).toBeCloseTo(lat.height / 2);
    expect(lat.b[0]).toBeCloseTo(-lat.width / 2);
    expect(lat.across).toBeGreaterThan(2);
    expect(lat.across).toBeLessThan(2.3);
    expect(lat.confidence).toBeGreaterThanOrEqual(REPEAT.minConfidence);
  });

  test('recovers a rectangular lattice within 3%, snapped to the axes', () => {
    const lat = rectangular.rep!.lattice;
    expect(lat.kind).toBe('rectangular');
    expect(Math.abs(lat.width / (144 * rectangular.scale) - 1)).toBeLessThan(0.03);
    expect(Math.abs(lat.height / (126 * rectangular.scale) - 1)).toBeLessThan(0.03);
    expect(lat.a).toEqual([lat.width, 0]);
    expect(lat.b).toEqual([0, lat.height]);
  });

  test('finds the lattice wherever it starts, and with more jitter', () => {
    for (const opts of [{ origin: [37, 51] as [number, number], seed: 5 }, { W: 600, H: 520, seed: 12 }, { seed: 9, jitter: 5 }]) {
      const c = cloth(opts);
      const lat = c.rep!.lattice;
      expect(lat.kind).toBe('centred');
      expect(Math.abs(lat.width / (224 * c.scale) - 1)).toBeLessThan(0.03);
      expect(Math.abs(lat.height / (252 * c.scale) - 1)).toBeLessThan(0.03);
    }
  });

  test('is null on pictures that do not repeat', () => {
    // The flower, in both modes.
    const flower = { W: 480, H: 620, px: makePixels('flower', 480, 620) };
    for (const weaving of [false, true]) {
      const m = fitPalette(preparePicture(flower.px, flower.W, flower.H, { weaving }), 4);
      expect(findRepeat(sourceLabels(m), m.prepared.W, m.prepared.H, m.K)).toBeNull();
    }
    // The v2 test photo (b) and its motif, and the v3 woven panel (a colour-block weaving).
    for (const img of [toSource(wovenPhoto(480, 640)), toSource(wovenPhoto(480, 640), WOVEN.motif), toSource(wovenTexture({ W: 480, H: 640, warps: 24 }))]) {
      expect(repeatOf(weavingModel(img))).toBeNull();
    }
    // Flat shapes and noise.
    expect(repeatOf(weavingModel(lowContrast()))).toBeNull();
    for (const K of [2, 4]) expect(findRepeat(noiseLabels(320, 300, K), 320, 300, K)).toBeNull();
    // One cluster: nothing to repeat.
    expect(findRepeat(new Uint8Array(100 * 100), 100, 100)).toBeNull();
  });

  test('needs at least 1.5 repeats each way', () => {
    // About 1.2 repeats across.
    const c = cloth({ W: 270, H: 560, P: 224, Q: 252 });
    expect(c.rep).toBeNull();
  });

  test('is deterministic', () => {
    const L = sourceLabels(centred.model);
    const { W, H } = centred.model.prepared;
    expect(findRepeat(L, W, H, centred.model.K)).toEqual(findRepeat(L, W, H, centred.model.K));
  });

  test('takes under 300 ms for a 1024 px picture', () => {
    // A clean 1024 x 768 label map of a centred lattice (the fold's input at full size).
    const W = 1024;
    const H = 768;
    const labels = new Uint8Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) labels[y * W + x] = floatMotif((x / 470) % 1, (y / 360) % 1, 'centred') ? 1 : 0;
    findRepeat(labels, W, H, 2);
    const t0 = performance.now();
    const lat = findRepeat(labels, W, H, 2);
    expect(performance.now() - t0).toBeLessThan(300);
    expect(lat?.kind).toBe('centred');
    expect(Math.abs(lat!.width / 470 - 1)).toBeLessThan(0.03);
  });
});

describe('the clean motif', () => {
  const c = cloth();
  const motif = c.rep!.motif;

  test('folding every copy removes the noise: it matches the generator’s tile at 95% or more', () => {
    const pc = pinkCluster(c.model);
    // Up to the phase the jitter of the copies gives it (a few pixels).
    let best = 0;
    for (let sy = -8; sy <= 8; sy++) {
      for (let sx = -8; sx <= 8; sx++) {
        let same = 0;
        for (let j = 0; j < motif.mh; j++) {
          for (let i = 0; i < motif.mw; i++) {
            const x = (i + 0.5 + sx) / c.scale;
            const y = (j + 0.5 + sy) / c.scale;
            const design = floatMotif((((x / 224) % 1) + 1) % 1, (((y / 252) % 1) + 1) % 1, 'centred');
            if ((motif.labels[j * motif.mw + i] === pc) === design) same++;
          }
        }
        best = Math.max(best, same / (motif.mw * motif.mh));
      }
    }
    expect(best).toBeGreaterThanOrEqual(0.95);
    // Each copy on its own is noisier: one repeat read straight off the picture (as woven floats).
    const L = sourceLabels(c.model);
    let raw = 0;
    for (let j = 0; j < motif.mh; j++) for (let i = 0; i < motif.mw; i++) if ((L[j * c.img.W + i] === pc) === floatAt((i + 0.5) / c.scale, (j + 0.5) / c.scale)) raw++;
    expect(raw / (motif.mw * motif.mh)).toBeLessThan(best);
  });

  test('finds the mirror symmetries and enforces them', () => {
    expect(motif.symmetry).toEqual({ mirrorX: true, mirrorY: true, rotate180: true });
    expect(motif.agreement.mirrorX).toBeGreaterThanOrEqual(REPEAT.symmetry);
    const { mw, mh, labels, cx, cy } = motif;
    for (let j = 0; j < mh; j++) {
      for (let i = 0; i < mw; i++) {
        const ii = (((2 * cx - i - 1) % mw) + mw) % mw;
        const jj = (((2 * cy - j - 1) % mh) + mh) % mh;
        expect(labels[j * mw + ii]).toBe(labels[j * mw + i]);
        expect(labels[jj * mw + i]).toBe(labels[j * mw + i]);
      }
    }
  });

  test('a pattern that is not mirrored is not made so', () => {
    // An L in each repeat, with 10% of the labels flipped.
    const W = 300;
    const H = 280;
    const noise = noiseLabels(W, H, 10, 3);
    const labels = new Uint8Array(W * H);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const u = (x / 100) % 1;
        const v = (y / 90) % 1;
        const L = (u < 0.25 && v < 0.7) || (v > 0.5 && v < 0.7 && u < 0.6);
        labels[y * W + x] = (L ? 1 : 0) ^ (noise[y * W + x] === 0 ? 1 : 0);
      }
    }
    const lat = findRepeat(labels, W, H, 2)!;
    expect(lat.kind).toBe('rectangular');
    const m = cleanMotif(labels, W, H, 2, lat);
    expect(m.symmetry).toEqual({ mirrorX: false, mirrorY: false, rotate180: false });
  });
});

describe('on the loom grid', () => {
  const c = cloth();
  const rep = c.rep as RepeatModel;
  const pc = pinkCluster(c.model);
  const rowsFor = (W: number) => Math.round(W * (c.img.H / c.img.W) * 1.5);

  test('every repeat is cell-identical, and the tile is exactly symmetric', () => {
    for (const W of [24, 32, 40]) {
      const H = rowsFor(W);
      const g = repeatGrid(rep, W, H);
      expect(g.n).toBe(W / 2);
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          if (x + g.n < W) expect(g.cells[y * W + x + g.n]).toBe(g.cells[y * W + x]);
          if (y + g.m < H) expect(g.cells[(y + g.m) * W + x]).toBe(g.cells[y * W + x]);
        }
      }
      expect(mirrored(g.tile, g.n, g.m, 0)).toBe(true);
      expect(mirrored(g.tile, g.n, g.m, 1)).toBe(true);
      // Centred: the second motif is the first moved half a repeat each way.
      for (let j = 0; j < g.m; j++) for (let i = 0; i < g.n; i++) expect(g.tile[((j + g.m / 2) % g.m) * g.n + ((i + g.n / 2) % g.n)]).toBe(g.tile[j * g.n + i]);
    }
  });

  test('the diagonal lines stay connected: one lattice, and one small diamond in each diamond', () => {
    for (const W of [24, 32, 40]) {
      const g = repeatGrid(rep, W, rowsFor(W));
      // The lattice is one piece; the two centre diamonds (the tile's middle and its corners) are the others.
      expect(components(g.tile, g.n, g.m, pc)).toBe(3);
      // And the grid is two colours.
      expect(new Set(g.cells).size).toBe(2);
    }
  });

  test('the tidy removes isolated cells but never breaks a diagonal line', () => {
    const n = 10;
    const m = 10;
    const tile = new Uint8Array(n * m);
    for (let i = 0; i < 10; i++) tile[i * n + i] = 1; // a diagonal line, one cell wide (wrapping round)
    tile[2 * n + 7] = 1; // a speck
    tile[7 * n + 2] = 1; // another
    const before = Uint8Array.from(tile);
    expect(tidyTile(tile, n, m, 2)).toBe(2);
    for (let i = 0; i < 10; i++) expect(tile[i * n + i]).toBe(1);
    expect(tile[2 * n + 7]).toBe(0);
    expect(tile[7 * n + 2]).toBe(0);
    expect(Array.from(tile).filter((v) => v).length).toBe(Array.from(before).filter((v) => v).length - 2);
  });

  test('the grid starts with the pattern centred', () => {
    // 32 warps: two whole repeats, mirrored about the middle of the grid.
    const W = 32;
    const H = rowsFor(W);
    const g = repeatGrid(rep, W, H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) expect(g.cells[y * W + W - 1 - x]).toBe(g.cells[y * W + x]);
  });

  test('warp suggestions: whole repeats of at least 10 cells, the current count first when it already is one', () => {
    expect(repeatCells(rep, 24)).toEqual({ cells: 12, whole: true });
    const at24 = repeatWarpSuggestions(rep, 24);
    expect(at24).toEqual([
      { warps: 24, repeats: 2, cells: 12 },
      { warps: 32, repeats: 2, cells: 16 },
      { warps: 40, repeats: 2, cells: 20 },
      { warps: 48, repeats: 2, cells: 24 },
    ]);
    // 23 warps cannot weave whole repeats; the nearest counts that do come first.
    const at23 = repeatWarpSuggestions(rep, 23);
    expect(at23.map((s) => s.warps)).toEqual([24, 32, 40]);
    for (const W of [16, 23, 60, 120]) {
      const list = repeatWarpSuggestions(rep, W);
      expect(list.length).toBeLessThanOrEqual(REPEAT.suggestions + 1);
      for (const s of list) {
        expect(s.warps).toBeGreaterThanOrEqual(REPEAT.minWarps);
        expect(s.warps).toBeLessThanOrEqual(REPEAT.maxWarps);
        expect(s.cells).toBeGreaterThanOrEqual(REPEAT.minCells);
        expect(s.repeats * s.cells).toBe(s.warps);
        // What the grid really does at that count.
        expect(repeatCells(rep, s.warps)).toEqual({ cells: s.cells, whole: true });
      }
    }
  });

  test('rated against its own clean motif; too few cells across a repeat is too detailed', () => {
    const opts = (W: number) => ({ warps: W, rows: rowsFor(W), autoRows: true, aspect: c.img.W / c.img.H, rowsPerWarp: 1.5 });
    const good = analyzeRepeat(c.model, rep, repeatGrid(rep, 32, rowsFor(32)), opts(32));
    expect(good.level).toBe('good');
    expect(good.reasons.map((r) => r.code)).not.toContain('too-detailed');
    // 16 warps: 8 cells a repeat.
    const coarse = analyzeRepeat(c.model, rep, repeatGrid(rep, 16, rowsFor(16)), opts(16));
    expect(coarse.level).not.toBe('good');
    const reason = coarse.reasons.find((r) => r.code === 'too-detailed');
    expect(reason).toBeDefined();
    const N = (reason as { recommendedWarps: number }).recommendedWarps;
    expect(repeatCells(rep, N).whole).toBe(true);
    expect(repeatCells(rep, N).cells).toBeGreaterThanOrEqual(REPEAT.minCells);
  });

  test('is deterministic', () => {
    expect(repeatGrid(rep, 24, 34)).toEqual(repeatGrid(rep, 24, 34));
    const again = repeatOf(weavingModel(toSource(floatLattice())))!;
    expect(again.lattice).toEqual(rep.lattice);
    expect(repeatGrid(again, 24, 34).cells).toEqual(repeatGrid(rep, 24, 34).cells);
  });

  test('only in weaving mode', () => {
    const m = fitPalette(preparePicture(c.img.px, c.img.W, c.img.H), 4);
    expect(repeatOf(m)).toBeNull();
  });
});
