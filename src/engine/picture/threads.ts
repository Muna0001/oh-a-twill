/**
 * Thread texture in photos of weavings (docs/briefs/picture-v3.md, parts B and C).
 *
 * A weft-faced weave is a lattice of yarn bumps: one bump per warp along a row, one
 * row of bumps per pick down the piece. Their light and shade repeat at the thread
 * pitch, so the luminance autocorrelation along x peaks at the warp pitch and along y
 * at the row pitch. From those:
 *
 *   warps       = crop width / x pitch
 *   rows        = crop height / y pitch
 *   rowsPerWarp = x pitch / y pitch (snapped to 1, 1.5 or 2 for the setting)
 *
 * `periodicityMap` scores each pixel by how periodic its neighbourhood is at those
 * pitches in both directions, which picks out the woven area from the fringe (periodic
 * across, not down), the hand and the room (not periodic at all). `suggestWeavingCrop`
 * turns that into a rectangle.
 *
 * Pure and deterministic.
 */
import { deltaE, rgbToOklab } from './oklab';
import { boxBlur } from './resample';
import type { CropRect } from './v2';

/** A local alias: looking up the global `Math` in a hot loop is slow in some sandboxes (Jest's VM). */
const M = Math;

/** Tunables, exported so tests and tools can name them. */
export const THREADS = {
  /** Shortest pitch looked for, in pixels (of the autocorrelation's sampling). */
  minPitch: 4,
  /**
   * Warps in one repeat across. In weft-faced plain weave the weft goes over every other
   * warp and the next row over the warps between (a brick pattern), so along a thin strip
   * the bumps repeat every two warps. Checked on the owner's photo: 2 gives its 24 warps.
   */
  warpsPerRepeat: 2,
  /**
   * Profiles are cut into segments this many to a side (across, down); the longest repeat
   * looked for is half a segment. Down, one segment the whole height: a photo taken at a
   * slant has rows closer together at one end, and the whole height averages them (half
   * heights read the long end's pitch and undercount the owner's panel by about 2 rows).
   */
  segments: [2, 1] as readonly number[],
  /**
   * The repeat across is read on strips this many pixels thick (thinner than a row, so each
   * stays in one row's bumps), one every `stripStride` pixels. The rows are then read on
   * strips one repeat wide, where the brick offset of alternate rows evens out.
   */
  strip: 3,
  stripStride: 4,
  /** Below this the estimate says nothing (warps and rows null). */
  minConfidence: 0.15,
  /**
   * Row density settings the raw ratio snaps to. 1.25 is there because the owner's photo
   * reads 1.2–1.3: with only 1 and 1.5, which way it snapped was down to noise.
   */
  densitySteps: [1, 1.25, 1.5, 2] as readonly number[],
  /** Periodicity map: the neighbourhood, in rows. */
  mapRadius: 2.5,
  /** Suggested crop: pixels scoring at least this share of the high (98th percentile) score are woven. */
  mapThreshold: 0.12,
  /**
   * Suggested crop, and the offer to switch on weaving mode: below this regularity, no
   * suggestion (start from the whole picture).
   */
  cropConfidence: 0.15,
  /**
   * Edges of the suggested crop (`refineEdges`): the periodicity map is smoothed over a few
   * rows, so its area stops short of the woven edge. A side moves out while a strip one row
   * pitch wide keeps the colour of the strip just inside it (ΔE_OK under `edgeColor`). The
   * top and bottom move out (or in) to the last row whose texture runs across (vertical
   * change at least the woven area's median times horizontal change, and at least
   * `edgeAcross`), bridging up to `edgeGap` pitches of other rows (a band of a different
   * weave), and then back half a pitch, since the test reads half a pitch each way. Each
   * side moves at most `edgeReach` of the picture.
   */
  edgeColor: 0.065,
  edgeAcross: 1.1,
  edgeGap: 3,
  edgeReach: 0.15,
  /** Tiles agree on their repeats when both periods are within this share of each other. */
  tileAgreement: 0.2,
} as const;

export interface ThreadEstimate {
  /** Warps across the region, or null when the texture is not regular enough to count. */
  warps: number | null;
  /** Rows (picks) down the region, or null. */
  rows: number | null;
  /** Rows in the width of one warp, snapped to `THREADS.densitySteps`, or null. */
  rowsPerWarp: number | null;
  /** The same, unsnapped. */
  rowsPerWarpRaw: number | null;
  /** The repeat across a row (`THREADS.warpsPerRepeat` warps) and the row pitch, in pixels of the input (null when not found). */
  pitchX: number | null;
  pitchY: number | null;
  /** 0..1: how regular the texture is (the weaker of the two directions' autocorrelation peaks). */
  confidence: number;
}

/** Luminance (0..1) of r, g, b triples (0..255) inside a pixel rectangle. */
function luminance(px: Float32Array, W: number, x0: number, y0: number, w: number, h: number): Float32Array {
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = ((y0 + y) * W + x0 + x) * 3;
      out[y * w + x] = (0.2126 * px[o] + 0.7152 * px[o + 1] + 0.0722 * px[o + 2]) / 255;
    }
  }
  return out;
}

/** The crop in whole pixels, at least 1 x 1. */
function pixelRect(W: number, H: number, crop: CropRect | null | undefined): { x0: number; y0: number; w: number; h: number } {
  if (!crop) return { x0: 0, y0: 0, w: W, h: H };
  const x0 = M.max(0, M.min(W - 1, M.round(crop.x * W)));
  const y0 = M.max(0, M.min(H - 1, M.round(crop.y * H)));
  const w = M.max(1, M.min(W - x0, M.round(crop.w * W)));
  const h = M.max(1, M.min(H - y0, M.round(crop.h * H)));
  return { x0, y0, w, h };
}

/** A repeat found in a profile autocorrelation. */
export interface Repeat {
  /** Period in pixels (fractional). */
  period: number;
  /** 0..1: half the drop from the peak at `period` to the dip before it (1 for a clean sine wave). */
  strength: number;
}

/**
 * Autocorrelation of short luminance profiles, summed. Along x (`axis` 0) the profiles
 * are column means over horizontal strips `strip` px thick, cut into segments `seg` px
 * long; along y the same turned round. Each profile has its own moving average (radius
 * `seg / 6`) taken off, so colour areas and light do not count, only the texture.
 * Short strips and segments keep each profile straight on a photo of a curved piece.
 */
export function profileAutocorrelation(lum: Float32Array, w: number, h: number, axis: 0 | 1, strip: number, seg: number, maxLag: number, stride = strip / 2, window = maxLag): Float64Array {
  const len = axis === 0 ? w : h;
  const across = axis === 0 ? h : w;
  const sh = M.max(1, M.min(across, M.round(strip)));
  const sl = M.max(4, M.min(len, M.round(seg)));
  const L = M.max(1, M.min(sl - 1, M.floor(maxLag)));
  const win = M.max(1, M.min(L, M.round(window)));
  const tot = new Float64Array(L + 1);
  const prof = new Float64Array(sl);
  const hp = new Float64Array(sl);
  const cum = new Float64Array(sl + 1);
  const stepA = M.max(1, M.floor(stride));
  const stepS = M.max(1, M.floor(sl / 2));
  for (let s = 0; s + sh <= across; s += stepA) {
    for (let a = 0; a + sl <= len; a += stepS) {
      for (let i = 0; i < sl; i++) {
        let t = 0;
        if (axis === 0) for (let j = s; j < s + sh; j++) t += lum[j * w + a + i];
        else {
          const row = (a + i) * w;
          for (let j = s; j < s + sh; j++) t += lum[row + j];
        }
        prof[i] = t / sh;
        cum[i + 1] = cum[i] + prof[i];
      }
      for (let i = 0; i < sl; i++) {
        const lo = M.max(0, i - win);
        const hi = M.min(sl, i + win + 1);
        hp[i] = prof[i] - (cum[hi] - cum[lo]) / (hi - lo);
      }
      for (let l = 0; l <= L; l++) {
        let t = 0;
        for (let i = 0; i + l < sl; i++) t += hp[i] * hp[i + l];
        tot[l] += t / (sl - l);
      }
    }
  }
  const out = new Float64Array(L + 1);
  if (!(tot[0] > 0)) return out;
  for (let l = 0; l <= L; l++) out[l] = tot[l] / tot[0];
  return out;
}

/**
 * The repeat in an autocorrelation: the first peak after the first dip (at about half
 * the period), refined with a parabola. Null when there is none past `min`.
 */
export function firstRepeat(r: Float64Array, min: number): Repeat | null {
  let dip = -1;
  for (let l = 1; l < r.length - 1; l++) {
    if (r[l] <= r[l - 1] && r[l] < r[l + 1]) {
      dip = l;
      break;
    }
  }
  if (dip < 0) return null;
  let peak = -1;
  for (let l = dip + 1; l < r.length - 1; l++) {
    if (r[l] >= r[l - 1] && r[l] > r[l + 1]) {
      peak = l;
      break;
    }
  }
  if (peak < 0 || peak < min) return null;
  const a = r[peak - 1];
  const b = r[peak];
  const c = r[peak + 1];
  const den = a - 2 * b + c;
  const shift = den < 0 ? M.max(-0.5, M.min(0.5, (0.5 * (a - c)) / den)) : 0;
  return { period: peak + shift, strength: M.max(0, M.min(1, (b - r[dip]) / 2)) };
}

/** `firstRepeat` of `profileAutocorrelation` along an axis, with `THREADS.segments` segments to the side. */
function repeatAlong(lum: Float32Array, w: number, h: number, axis: 0 | 1, strip: number, stride: number): Repeat | null {
  const seg = M.max(THREADS.minPitch * 8, (axis === 0 ? w : h) / THREADS.segments[axis]);
  const rep = firstRepeat(profileAutocorrelation(lum, w, h, axis, strip, seg, seg / 2, stride), THREADS.minPitch);
  if (!rep) return null;
  // Again with each profile's moving average one period long taken off: that keeps all of
  // the repeat and drops colour areas and light, which would dilute it (the strength) and,
  // down the picture, pull the peak short (bands of colour a few rows deep). Down, the row
  // pitch is the highest peak of this one near the first reading.
  let P = rep.period;
  const r = profileAutocorrelation(lum, w, h, axis, strip, seg, M.ceil(P * 1.25) + 1, stride, P / 2);
  if (axis === 1) {
    let best = -1;
    for (let l = M.max(2, M.floor(P * 0.75)); l < r.length - 1; l++) if (r[l] >= r[l - 1] && r[l] > r[l + 1] && (best < 0 || r[l] > r[best])) best = l;
    if (best > 0) {
      const a = r[best - 1];
      const b = r[best];
      const c = r[best + 1];
      const den = a - 2 * b + c;
      P = best + (den < 0 ? M.max(-0.5, M.min(0.5, (0.5 * (a - c)) / den)) : 0);
    }
  }
  const at = (l: number): number => {
    const i = M.floor(l);
    const f = l - i;
    return r[i] * (1 - f) + r[M.min(r.length - 1, i + 1)] * f;
  };
  return { period: P, strength: M.max(0, M.min(1, (at(P) - at(P / 2)) / 2)) };
}

/** The thread repeats of a luminance region: across (`x`, a row's bump repeat) and down (`y`, the row pitch). */
export function readRepeats(lum: Float32Array, w: number, h: number): { x: Repeat | null; y: Repeat | null } {
  const x = repeatAlong(lum, w, h, 0, THREADS.strip, THREADS.stripStride);
  const y = x ? repeatAlong(lum, w, h, 1, x.period, x.period / 2) : null;
  return { x, y };
}

/** The nearest row density setting. */
export function snapDensity(raw: number): number {
  let best: number = THREADS.densitySteps[0];
  for (const d of THREADS.densitySteps) if (M.abs(d - raw) < M.abs(best - raw)) best = d;
  return best;
}

/** `estimateThreads` from the repeats read on a region w x h. */
function fromRepeats(x: Repeat | null, y: Repeat | null, w: number, h: number): ThreadEstimate {
  if (!x || !y) return { warps: null, rows: null, rowsPerWarp: null, rowsPerWarpRaw: null, pitchX: x?.period ?? null, pitchY: y?.period ?? null, confidence: 0 };
  const warpPitch = x.period / THREADS.warpsPerRepeat;
  const raw = warpPitch / y.period;
  const confidence = M.min(x.strength, y.strength);
  const sure = confidence >= THREADS.minConfidence;
  return {
    warps: sure ? M.round(w / warpPitch) : null,
    rows: sure ? M.round(h / y.period) : null,
    rowsPerWarp: sure ? snapDensity(raw) : null,
    rowsPerWarpRaw: sure ? raw : null,
    pitchX: x.period,
    pitchY: y.period,
    confidence,
  };
}

/**
 * Counts the warps and rows of a photographed weaving inside `crop` (the whole picture
 * when null). `px` is r, g, b triples (0..255), W x H. Deterministic.
 */
export function estimateThreads(px: Float32Array, W: number, H: number, crop?: CropRect | null): ThreadEstimate {
  const { x0, y0, w, h } = pixelRect(W, H, crop);
  if (w < THREADS.minPitch * 8 || h < THREADS.minPitch * 8) return fromRepeats(null, null, w, h);
  const { x, y } = readRepeats(luminance(px, W, x0, y0, w, h), w, h);
  return fromRepeats(x, y, w, h);
}

/** A box blur along x only, radius r (edges clamped). */
function blurAcross(src: Float32Array, w: number, h: number, r: number): Float32Array {
  if (r < 1) return src;
  const out = new Float32Array(w * h);
  const n = 2 * r + 1;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let sum = 0;
    for (let k = -r; k <= r; k++) sum += src[row + M.min(w - 1, M.max(0, k))];
    for (let x = 0; x < w; x++) {
      out[row + x] = sum / n;
      sum += src[row + M.min(w - 1, x + r + 1)] - src[row + M.max(0, x - r)];
    }
  }
  return out;
}

/**
 * How strongly each pixel's neighbourhood repeats down the picture at the row pitch
 * `py`: rows of yarn bumps are like themselves one row away and unlike themselves half a
 * row away; flat areas, single edges, noise and a fringe (strands that run straight down)
 * are not. The score is the local mean of (half-row difference)² minus (whole-row
 * difference)², over a neighbourhood `THREADS.mapRadius` rows across. Luminance is first
 * blurred across over one repeat `px` (two warps), so the brick offset of alternate rows
 * evens out and the rows read as stripes. Not negative.
 */
export function periodicityMap(src: Float32Array, w: number, h: number, py: number, px: number): Float32Array {
  const lum = blurAcross(src, w, h, M.round(px / 2));
  const half = M.max(1, M.round(py / 2));
  const full = M.max(2, M.round(py));
  const e = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const yh0 = M.max(0, y - half) * w;
    const yh1 = M.min(h - 1, y + half) * w;
    const yf0 = M.max(0, y - full) * w;
    const yf1 = M.min(h - 1, y + full) * w;
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const v = lum[row + x];
      const a = v - 0.5 * (lum[yh0 + x] + lum[yh1 + x]);
      const b = v - 0.5 * (lum[yf0 + x] + lum[yf1 + x]);
      e[row + x] = a * a - b * b;
    }
  }
  const out = boxBlur(e, w, h, M.max(1, THREADS.mapRadius * py), 2);
  for (let i = 0; i < w * h; i++) if (out[i] < 0) out[i] = 0;
  return out;
}

export interface WeavingCrop {
  /**
   * The woven area, or null when the photo does not show one clearly, or the weaving fills
   * it (start from the whole picture).
   */
  crop: CropRect | null;
  /**
   * 0..1: how regular the rows are in the strongest part of the photo. At or above
   * `THREADS.cropConfidence` the photo looks like a weaving (offer weaving mode).
   */
  confidence: number;
  /** The thread estimate inside the crop (or the whole picture). */
  threads: ThreadEstimate;
}

/** Largest 4-connected component of `mask` (w x h), as a mask. Deterministic (scan order). */
function largestComponent(mask: Uint8Array, w: number, h: number): Uint8Array {
  const label = new Int32Array(w * h).fill(-1);
  const stack = new Int32Array(w * h);
  let bestLabel = -1;
  let bestSize = 0;
  let next = 0;
  for (let s = 0; s < w * h; s++) {
    if (!mask[s] || label[s] >= 0) continue;
    let top = 0;
    stack[top++] = s;
    label[s] = next;
    let size = 0;
    while (top > 0) {
      const i = stack[--top];
      size++;
      const x = i % w;
      const y = (i - x) / w;
      if (x > 0 && mask[i - 1] && label[i - 1] < 0) {
        label[i - 1] = next;
        stack[top++] = i - 1;
      }
      if (x < w - 1 && mask[i + 1] && label[i + 1] < 0) {
        label[i + 1] = next;
        stack[top++] = i + 1;
      }
      if (y > 0 && mask[i - w] && label[i - w] < 0) {
        label[i - w] = next;
        stack[top++] = i - w;
      }
      if (y < h - 1 && mask[i + w] && label[i + w] < 0) {
        label[i + w] = next;
        stack[top++] = i + w;
      }
    }
    if (size > bestSize) {
      bestSize = size;
      bestLabel = next;
    }
    next++;
  }
  const out = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) if (label[i] === bestLabel) out[i] = 1;
  return out;
}

/** The value at quantile q (0..1) of a copy of `v`. */
function quantile(v: ArrayLike<number>, q: number): number {
  const s = Float64Array.from(v).sort();
  return s.length ? s[M.max(0, M.min(s.length - 1, M.round(q * (s.length - 1))))] : 0;
}

/**
 * The thread repeats of a photo of a weaving, read on tiles (`agreedTile`), so a photo
 * with a fringe and a background still gives the woven rows. Null when no tile repeats
 * both ways.
 */
export function strongestRepeats(px: Float32Array, W: number, H: number): { x: Repeat; y: Repeat } | null {
  return strongestTile(luminance(px, W, 0, 0, W, H), W, H);
}

function strongestTile(lum: Float32Array, W: number, H: number): { x: Repeat; y: Repeat } | null {
  // Quarter tiles first; half tiles, then the whole picture, only when no quarter tile is
  // regular enough (a coarse weave's repeat is too long for a quarter).
  let fallback: { x: Repeat; y: Repeat } | null = null;
  for (const share of [4, 2, 1]) {
    const best = agreedTile(lum, W, H, share);
    if (best && M.min(best.x.strength, best.y.strength) >= THREADS.minConfidence) return best;
    fallback = fallback ?? best;
  }
  return fallback;
}

/**
 * Among tiles 1/share of each side (overlapping by half), the one that most others agree
 * with. The woven area is several tiles with the same repeats; a fringe or a patterned
 * cloth is usually one or two. Each tile scores the strengths of the tiles that agree with it.
 */
function agreedTile(lum: Float32Array, W: number, H: number, share: number): { x: Repeat; y: Repeat } | null {
  const found: { x: Repeat; y: Repeat; s: number }[] = [];
  const tw = M.floor(W / share);
  const th = M.floor(H / share);
  for (let ty = 0; ty + th <= H; ty += M.max(1, M.floor(th / 2))) {
    for (let tx = 0; tx + tw <= W; tx += M.max(1, M.floor(tw / 2))) {
      const tile = new Float32Array(tw * th);
      for (let y = 0; y < th; y++) tile.set(lum.subarray((ty + y) * W + tx, (ty + y) * W + tx + tw), y * tw);
      const { x, y } = readRepeats(tile, tw, th);
      if (x && y) found.push({ x, y, s: M.min(x.strength, y.strength) });
    }
  }
  const near = (a: number, b: number): boolean => M.abs(a - b) <= THREADS.tileAgreement * M.max(a, b);
  let best: { x: Repeat; y: Repeat; s: number } | null = null;
  let bestScore = 0;
  for (const t of found) {
    let score = 0;
    for (const u of found) if (near(t.x.period, u.x.period) && near(t.y.period, u.y.period)) score += u.s;
    if (score > bestScore) {
      bestScore = score;
      best = t;
    }
  }
  return best ? { x: best.x, y: best.y } : null;
}

/** The rectangle `rect` moved out to the woven edges (see `THREADS.edgeColor`). `py`: the row pitch. */
function refineEdges(px: Float32Array, lum: Float32Array, W: number, H: number, rect: CropRect, py: number): CropRect {
  let x0 = M.round(rect.x * W);
  let x1 = M.round((rect.x + rect.w) * W);
  let y0 = M.round(rect.y * H);
  let y1 = M.round((rect.y + rect.h) * H);
  const P = M.max(2, M.round(py));
  const step = M.max(1, M.round(P / 2));
  const reachX = M.round(THREADS.edgeReach * W);
  const reachY = M.round(THREADS.edgeReach * H);

  // Sides: mean colour of each column over the rows of the rect.
  const colSum = new Float64Array(W * 3);
  for (let y = y0; y < y1; y++) {
    for (let x = 0; x < W; x++) {
      const o = (y * W + x) * 3;
      colSum[x * 3] += px[o];
      colSum[x * 3 + 1] += px[o + 1];
      colSum[x * 3 + 2] += px[o + 2];
    }
  }
  const stripLab = (a: number, b: number): number[] => {
    const lo = M.max(0, a);
    const hi = M.min(W, b);
    const c = [0, 0, 0];
    for (let x = lo; x < hi; x++) for (let k = 0; k < 3; k++) c[k] += colSum[x * 3 + k];
    const n = M.max(1, (hi - lo) * (y1 - y0));
    return rgbToOklab([c[0] / n, c[1] / n, c[2] / n]);
  };
  const refL = stripLab(x0, x0 + P);
  const refR = stripLab(x1 - P, x1);
  let nx0 = x0;
  while (nx0 - step >= 0 && x0 - (nx0 - step) <= reachX && deltaE(stripLab(nx0 - step, nx0 - step + P), refL) < THREADS.edgeColor) nx0 -= step;
  let nx1 = x1;
  while (nx1 + step <= W && nx1 + step - x1 <= reachX && deltaE(stripLab(nx1 + step - P, nx1 + step), refR) < THREADS.edgeColor) nx1 += step;
  x0 = nx0;
  x1 = nx1;

  // Top and bottom: how much the texture runs across, per row (over the new columns).
  const ex = new Float64Array(H);
  const ey = new Float64Array(H);
  for (let y = 1; y < H - 1; y++) {
    let a = 0;
    let b = 0;
    for (let x = M.max(1, x0); x < M.min(W - 1, x1); x++) {
      const gx = lum[y * W + x + 1] - lum[y * W + x - 1];
      const gy = lum[(y + 1) * W + x] - lum[(y - 1) * W + x];
      a += gx * gx;
      b += gy * gy;
    }
    ex[y] = a;
    ey[y] = b;
  }
  const half = step;
  const across = (y: number): number => {
    let a = 0;
    let b = 0;
    for (let k = -half; k <= half; k++) {
      const yy = M.min(H - 2, M.max(1, y + k));
      a += ex[yy];
      b += ey[yy];
    }
    return b / M.max(a, 1e-12);
  };
  const inside: number[] = [];
  for (let y = y0; y < y1; y++) inside.push(across(y));
  const threshold = M.max(THREADS.edgeAcross, quantile(inside, 0.5));
  const woven = (y: number): boolean => across(y) >= threshold;
  const gap = P * THREADS.edgeGap;
  const edge = (start: number, dir: 1 | -1): number => {
    // Grow: the farthest woven row reachable in hops of at most `gap` rows.
    let last = woven(start) ? start : null;
    for (let e = start + dir; e >= 0 && e < H && M.abs(e - start) <= reachY && M.abs(e - (last ?? start)) <= gap; e += dir) if (woven(e)) last = e;
    if (last !== null) return last;
    // Nothing woven out there: shrink to the first woven row inside.
    let e = start;
    while (M.abs(e - start) < reachY && e - dir >= 0 && e - dir < H && !woven(e)) e -= dir;
    return e;
  };
  y0 = M.min(y1 - 1, edge(y0, -1) + half);
  y1 = M.max(y0 + 1, edge(y1 - 1, 1) + 1 - half);
  return { x: x0 / W, y: y0 / H, w: (x1 - x0) / W, h: (y1 - y0) / H };
}

/**
 * The rectangle that holds the woven area of a photo of a weaving, leaving out the
 * fringe, loops, hand and room: the repeats are read on the most regular tile, each
 * pixel is scored on how strongly it repeats at that row pitch (`periodicityMap`), and the
 * largest connected area scoring at least `THREADS.mapThreshold` of the high (98th
 * percentile) score is taken, without its thin spurs (rows and columns holding less than
 * a quarter of its typical extent). Run twice: the second pass reads the repeats inside
 * the first rectangle; its edges are then moved out to the woven edge (`refineEdges`). The crop is null when unsure, or when the area is a sliver or
 * nearly the whole photo. `confidence` is the regularity of the strongest tile.
 */
export function suggestWeavingCrop(px: Float32Array, W: number, H: number): WeavingCrop {
  const lum = luminance(px, W, 0, 0, W, H);
  const first = strongestTile(lum, W, H);
  const confidence = first ? M.min(first.x.strength, first.y.strength) : 0;
  let reps = first;
  let rect: CropRect | null = null;
  for (let pass = 0; pass < 2 && reps; pass++) {
    const map = periodicityMap(lum, W, H, reps.y.period, reps.x.period);
    const high = quantile(map, 0.98);
    if (!(high > 0)) break;
    const mask = new Uint8Array(W * H);
    for (let i = 0; i < W * H; i++) mask[i] = map[i] >= THREADS.mapThreshold * high ? 1 : 0;
    const comp = largestComponent(mask, W, H);
    const colCount = new Float64Array(W);
    const rowCount = new Float64Array(H);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        if (!comp[y * W + x]) continue;
        colCount[x]++;
        rowCount[y]++;
      }
    }
    const bounds = (count: Float64Array): [number, number] | null => {
      const typical = quantile(Array.from(count).filter((c) => c > 0), 0.9);
      let a = -1;
      let b = -1;
      for (let i = 0; i < count.length; i++) {
        if (count[i] >= typical * 0.25) {
          if (a < 0) a = i;
          b = i;
        }
      }
      return a < 0 ? null : [a, b + 1];
    };
    const bx = bounds(colCount);
    const by = bounds(rowCount);
    if (!bx || !by) break;
    rect = { x: bx[0] / W, y: by[0] / H, w: (bx[1] - bx[0]) / W, h: (by[1] - by[0]) / H };
    const { x0, y0, w, h } = pixelRect(W, H, rect);
    const inner = readRepeats(luminance(px, W, x0, y0, w, h), w, h);
    if (inner.x && inner.y) reps = { x: inner.x, y: inner.y };
  }
  if (rect && reps) rect = refineEdges(px, lum, W, H, rect, reps.y.period);
  const area = rect ? rect.w * rect.h : 0;
  // A sliver is not the weaving; nearly all of the photo is as good as no crop.
  const crop = rect && confidence >= THREADS.cropConfidence && area > 0.04 && area < 0.9 ? rect : null;
  return { crop, confidence, threads: estimateThreads(px, W, H, crop) };
}
