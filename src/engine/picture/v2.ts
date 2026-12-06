/**
 * Picture pipeline v2 (docs/briefs/picture-v2.md, part A).
 *
 *   source pixels (the cropped picture, sampled 480 px wide, or narrower to stay under 200k pixels)
 *     → lighting correction (flat field, only when the light is uneven), OKLab,
 *       edge-preserving smoothing                                  (`preparePicture`: once per picture and crop)
 *     → palette: k-means++ in OKLab, near-duplicates merged       (`fitPalette`: once per picture, crop and k)
 *     → every source pixel labelled with a palette colour
 *     → grid at W x H: each cell takes the most common label among the source
 *       pixels it covers, then tidy                               (`gridFromModel`: cheap, per warp count)
 *
 * v1 (`quantize`) is untouched; projects say which one they use.
 *
 * Weaving mode (docs/briefs/picture-v3.md, part B), for photos of weavings: before the
 * usual smoothing, a median over about one row pitch (measured on the photo) flattens
 * each yarn bump into one patch; lightness counts for `V2.weavingLightness` of a and b
 * when clustering; and two clusters that are one yarn in light and shade are merged.
 */
import type { PaletteColor, PictureGrid } from '../types';
import { hex, nameColor } from './color';
import { tidyGrid } from './kmeans';
import { linearToOklab, oklabToRgb, srgbToLinear } from './oklab';
import { bilateral, boxBlur, median3, medianSeparable } from './resample';
import { estimateThreads, strongestRepeats, THREADS, type ThreadEstimate } from './threads';

/** A local alias: looking up the global `Math` in a hot loop is slow in some sandboxes (Jest's VM). */
const M = Math;

/** Pixels as OKLab triples: float32 storage, or an exact float64 copy for hot loops. */
type Px = Float32Array | Float64Array;

/** A crop of the picture, as fractions (0..1) of its width and height. */
export interface CropRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Tunables, exported so tests and tools can name them. */
export const V2 = {
  /** Source pixels per cell side at the most warps (120). */
  subSamples: 4,
  /** The source is sampled at this width (4 sub-pixels per warp at 120 warps). */
  sourceWidth: 480,
  /** Most source pixels (about 480 x 416): a taller picture is sampled narrower, to keep the first build fast. */
  sourceMaxPixels: 200000,
  /** Illumination blur radius, as a fraction of the short side. */
  lightRadius: 1 / 8,
  /** Lighting is corrected only when the background's light varies by more than this share of its median. */
  lightThreshold: 0.12,
  /** Smoothing before the palette is fitted (see `preparePicture`). */
  medianPasses: 2,
  bilateralRadius: 3,
  bilateralSigma: 0.08,
  bilateralPasses: 3,
  /** A pixel is on an edge when the colour across it changes by this much (ΔE_OK). */
  flatGradient: 0.05,
  /** A pixel is read as a mix of two palette colours (and given the nearer one) when that explains it this much better. */
  mixMargin: 0.02,
  /** Clusters closer than this (ΔE_OK) are merged. */
  mergeDistance: 0.06,
  /** k-means is fitted on at most this many pixels, picked with the fixed-seed PRNG. */
  fitPixels: 20000,
  /** Trading a near-duplicate for a missed colour (see `trade`): pixels this far from every colour... */
  tradeFar: 0.12,
  /** ...at least this share of them... */
  tradeShare: 0.01,
  /** ...and two colours this close. */
  tradeNear: 0.12,
  /** k-means++ starts per fit (the best is kept). */
  fitStarts: 4,
  kmeansIterations: 16,
  /** Weaving mode: lightness is scaled by this against a and b for clustering (tuned on the owner's photo). */
  weavingLightness: 0.5,
  /**
   * Weaving mode: texture removal. A separable median, `weavingMedianX` row pitches either
   * side across and `weavingMedianY` down (so about two pitches by one).
   */
  weavingMedianX: 1,
  weavingMedianY: 0.5,
  /**
   * Weaving mode: one yarn in light and shade. Shade scales a colour's L, a and b alike in
   * OKLab (all three are cube roots of the light), so the lit and shaded sides of a yarn
   * share a/L and b/L. Two clusters are merged when those are within `shadeTolerance`...
   */
  shadeTolerance: 0.05,
  /** ...and the darker one's lightness is at least this share of the lighter one's. */
  shadeRatio: 0.6,
  /** Weaving mode: swatches are the median of each yarn's pixels between these lightness percentiles. */
  weavingDisplayFrom: 0.6,
  weavingDisplayTo: 0.9,
} as const;

/** The same fixed-seed generator as v1's k-means (mulberry32, seed 1234567). */
function prng(): () => number {
  let seed = 1234567;
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = M.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + M.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A crop clamped to the picture. Null for no crop, the whole picture, or one too small to use. */
export function cleanCrop(c: CropRect | null | undefined): CropRect | null {
  if (!c) return null;
  const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
  const x = M.min(1, M.max(0, num(c.x, 0)));
  const y = M.min(1, M.max(0, num(c.y, 0)));
  const w = M.min(1 - x, M.max(0, num(c.w, 1)));
  const h = M.min(1 - y, M.max(0, num(c.h, 1)));
  if (w < 0.02 || h < 0.02) return null;
  if (x <= 0.0005 && y <= 0.0005 && w >= 0.999 && h >= 0.999) return null;
  return { x, y, w, h };
}

/**
 * The size the source is sampled at for a picture (or crop) of cw x ch pixels:
 * 480 px wide, keeping the shape, but no more than `V2.sourceMaxPixels` in all
 * (a very tall picture is sampled narrower).
 */
export function sourceSize(cw: number, ch: number): { W: number; H: number } {
  const aspect = M.max(1e-3, ch) / M.max(1e-3, cw);
  let W = V2.sourceWidth;
  let H = W * aspect;
  if (W * H > V2.sourceMaxPixels) {
    const f = M.sqrt(V2.sourceMaxPixels / (W * H));
    W *= f;
    H *= f;
  }
  return { W: M.max(V2.subSamples, M.round(W)), H: M.max(V2.subSamples, M.round(H)) };
}

/* ---------- Stage 1: lighting, colour space, smoothing ---------- */

/** The source, lighting-corrected, smoothed, in OKLab. One per picture and crop. */
export interface PreparedPicture {
  W: number;
  H: number;
  /** OKLab triples after lighting correction and edge-preserving smoothing. */
  lab: Float32Array;
  /** OKLab lightness before smoothing (after lighting correction), for the texture measure. */
  rawL: Float32Array;
  /** 1 where the smoothed picture is locally flat (not on an edge between colours). */
  flat: Uint8Array;
  lightingCorrected: boolean;
  /** Low-frequency light range before correction, relative to the median light. */
  lightRange: number;
  /** Prepared as a photo of a weaving (see `preparePicture`). Default false. */
  weaving?: boolean;
  /** `lab` holds lightness times this (weaving mode: `V2.weavingLightness`). Default 1. */
  lWeight?: number;
  /** Weaving mode: the lighting-corrected OKLab before texture removal (true lightness), for display colours. */
  display?: Float32Array;
  /** Weaving mode: the threads counted on the source. */
  threads?: ThreadEstimate;
}

/** Options for `preparePicture`. */
export interface PrepareOptions {
  /** A photo of a weaving: remove the thread texture and weigh lightness down (picture-v3, part B). */
  weaving?: boolean;
}

/**
 * Converts source pixels (r, g, b triples, 0..255, sw x sh) to OKLab:
 *
 * 1. Lighting. Illumination is a heavy blur of luminance (box blur x 3,
 *    radius 1/8 of the short side). It is estimated from the background
 *    (pixels near the picture's most common colour), so that large shapes are
 *    not mistaken for shadows; away from any background it is taken as the median. When
 *    it varies by more than `V2.lightThreshold` of the median, each pixel is
 *    divided by it (Retinex-style flat field) and re-scaled to the median.
 * 2. Smoothing. A 3 x 3 median (removes the thin shadow lines between
 *    threads), then an edge-preserving bilateral filter (evens out the light
 *    and shade on each thread without blurring the edge of a shape).
 * 3. Flat pixels: those not on an edge. The palette is fitted to these only,
 *    so the in-between colours along every edge do not take a palette slot.
 *
 * Weaving mode adds, before step 2, texture removal: the row pitch is measured on the
 * photo (`estimateThreads`) and a separable median (`V2.weavingMedianX` pitches either
 * side across, `V2.weavingMedianY` down) turns each yarn bump into one flat patch. After
 * step 2 lightness is scaled by `V2.weavingLightness`, so clusters split on colour more
 * than on light and shade. Display colours come from the photo before texture removal.
 */
export function preparePicture(px: Float32Array, W: number, H: number, opts: PrepareOptions = {}): PreparedPicture {
  const n = W * H;
  if (px.length < n * 3) throw new RangeError(`preparePicture: expected ${n * 3} channel values, got ${px.length}`);
  const { lab: corrected, lightingCorrected, lightRange } = correctLighting(px, W, H);
  const rawL = new Float32Array(n);
  for (let i = 0; i < n; i++) rawL[i] = corrected[i * 3];
  let lab = corrected;
  let threads: ThreadEstimate | undefined;
  if (opts.weaving) {
    threads = estimateThreads(px, W, H);
    // The rows of the most regular part (the whole picture may hold a fringe and a room too).
    // Without one, assume about 40 rows down the picture; never more than a twentieth of it.
    const best = strongestRepeats(px, W, H);
    const pitch = M.min(H / 20, best && best.y.strength >= THREADS.minConfidence ? best.y.period : (threads.pitchY ?? H / 40));
    lab = medianSeparable(corrected, W, H, pitch * V2.weavingMedianX, pitch * V2.weavingMedianY);
  }
  for (let i = 0; i < V2.medianPasses; i++) lab = median3(lab, W, H);
  for (let i = 0; i < V2.bilateralPasses; i++) lab = bilateral(lab, W, H, V2.bilateralRadius, V2.bilateralSigma);
  if (!opts.weaving) return { W, H, lab, rawL, flat: flatPixels(lab, W, H), lightingCorrected, lightRange };
  const lWeight = V2.weavingLightness;
  for (let i = 0; i < n; i++) lab[i * 3] *= lWeight;
  return { W, H, lab, rawL, flat: flatPixels(lab, W, H), lightingCorrected, lightRange, weaving: true, lWeight, display: corrected, threads };
}

/** 1 where the colour changes by less than `V2.flatGradient` (ΔE_OK) across the pixel in both directions. */
function flatPixels(lab: Float32Array, W: number, H: number): Uint8Array {
  const flat = new Uint8Array(W * H);
  const t = V2.flatGradient * V2.flatGradient;
  const d2 = (i: number, j: number) => {
    const a = lab[i * 3] - lab[j * 3];
    const b = lab[i * 3 + 1] - lab[j * 3 + 1];
    const c = lab[i * 3 + 2] - lab[j * 3 + 2];
    return a * a + b * b + c * c;
  };
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      const l = x > 0 ? i - 1 : i;
      const r = x < W - 1 ? i + 1 : i;
      const u = y > 0 ? i - W : i;
      const dn = y < H - 1 ? i + W : i;
      if (d2(l, r) < t && d2(u, dn) < t) flat[i] = 1;
    }
  }
  return flat;
}

/** Step 1 of `preparePicture`: OKLab, with the light evened out when it is uneven. */
function correctLighting(px: Float32Array, W: number, H: number): { lab: Float32Array; lightingCorrected: boolean; lightRange: number } {
  const n = W * H;
  const lin = new Float32Array(n * 3);
  const lut = new Float32Array(256 * 16);
  for (let i = 0; i < lut.length; i++) lut[i] = srgbToLinear(i / 16);
  for (let i = 0; i < n * 3; i++) lin[i] = lut[M.max(0, M.min(lut.length - 1, M.round(px[i] * 16)))];
  const lab = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) linearToOklab(lin[i * 3], lin[i * 3 + 1], lin[i * 3 + 2], lab, i * 3);
  const lightRange = flatField(lin, lab, W, H, V2.lightThreshold);
  if (!(lightRange > V2.lightThreshold)) return { lab, lightingCorrected: false, lightRange };
  // A strong gradient pushes part of the background out of the first mask: a second pass finishes the job.
  flatField(lin, lab, W, H, 0);
  return { lab, lightingCorrected: true, lightRange };
}

/**
 * The k-th smallest value (0-based) of `a`, reordering `a` in place (quickselect):
 * the same value a full sort would put at index k.
 */
function select(a: Float32Array, k: number): number {
  let lo = 0;
  let hi = a.length - 1;
  while (lo < hi) {
    const pivot = a[(lo + hi) >> 1];
    let i = lo;
    let j = hi;
    while (i <= j) {
      while (a[i] < pivot) i++;
      while (a[j] > pivot) j--;
      if (i <= j) {
        const t = a[i];
        a[i] = a[j];
        a[j] = t;
        i++;
        j--;
      }
    }
    if (k <= j) hi = j;
    else if (k >= i) lo = i;
    else return a[k];
  }
  return a[k];
}

/**
 * Estimates the light on the background and, when it varies by more than
 * `threshold` of its median, divides it out of `lin` (and `lab`) in place.
 * Returns the relative range (98th minus 2nd percentile, over the median).
 */
function flatField(lin: Float32Array, lab: Float32Array, W: number, H: number, threshold: number): number {
  const n = W * H;
  const mask = backgroundMask(lab, n);
  if (threshold > 0 && steppedLightness(lab, mask, n)) return 0;
  const YM = new Float32Array(n);
  for (let i = 0; i < n; i++) YM[i] = (0.2126 * lin[i * 3] + 0.7152 * lin[i * 3 + 1] + 0.0722 * lin[i * 3 + 2]) * mask[i];
  const r = M.max(1, M.round(M.min(W, H) * V2.lightRadius));
  const num = boxBlur(YM, W, H, r);
  const den = boxBlur(mask, W, H, r);
  // The background's own light where there is enough background nearby; elsewhere
  // nothing is known, so assume the median of what was measured.
  const known: number[] = [];
  for (let i = 0; i < n; i += 7) if (den[i] > 0.15) known.push(num[i] / den[i]);
  if (known.length === 0) return 0;
  known.sort((a, b) => a - b);
  const typical = known[known.length >> 1];
  const illum = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = M.min(1, den[i] / 0.15);
    illum[i] = den[i] > 1e-6 ? t * (num[i] / den[i]) + (1 - t) * typical : typical;
  }
  // Flat-fielding is multiplicative, so the range is measured relative to the median light.
  const work = Float32Array.from(illum);
  const at = (p: number) => select(work, M.round(p * (n - 1)));
  const target = at(0.5);
  const range = (at(0.98) - at(0.02)) / M.max(1e-4, target);
  if (!(range > threshold)) return range;
  for (let i = 0; i < n; i++) {
    const f = target / M.max(1e-4, illum[i]);
    const o = i * 3;
    let rr = lin[o] * f;
    let gg = lin[o + 1] * f;
    let bb = lin[o + 2] * f;
    // Keep the hue when a channel would clip.
    const mx = M.max(rr, gg, bb);
    if (mx > 1) {
      rr /= mx;
      gg /= mx;
      bb /= mx;
    }
    lin[o] = rr;
    lin[o + 1] = gg;
    lin[o + 2] = bb;
    linearToOklab(rr, gg, bb, lab, o);
  }
  return range;
}

/**
 * True when the background's lightness sits on a few exact levels (flat
 * digital artwork: a grey shape on a lighter grey, say) rather than spread
 * out the way light falling across a photo spreads it. Such steps are part of
 * the picture, not the light, so they are not flattened.
 */
function steppedLightness(lab: Float32Array, mask: Float32Array, n: number): boolean {
  const bins = new Uint32Array(201);
  let total = 0;
  for (let i = 0; i < n; i++) {
    if (!mask[i]) continue;
    bins[M.max(0, M.min(200, M.round(lab[i * 3] * 200)))]++;
    total++;
  }
  if (total === 0) return false;
  // The three fullest levels, each with its two neighbours (±0.005).
  const taken = new Uint8Array(201);
  let held = 0;
  for (let pick = 0; pick < 3; pick++) {
    let best = -1;
    for (let b = 0; b < 201; b++) if (!taken[b] && (best < 0 || bins[b] > bins[best])) best = b;
    if (best < 0) break;
    for (let b = M.max(0, best - 1); b <= M.min(200, best + 1); b++) {
      if (taken[b]) continue;
      taken[b] = 1;
      held += bins[b];
    }
  }
  return held >= total * 0.8;
}

/** 1 for pixels near the most common colour (chroma close, lightness within a wide band), else 0. */
function backgroundMask(lab: Float32Array, n: number): Float32Array {
  // Coarse histogram: L in 0.1 steps, a and b in 0.02 steps (clamped to ±0.3).
  const bins = new Map<number, number>();
  const key = (i: number) => {
    const L = M.min(9, M.max(0, M.floor(lab[i * 3] * 10)));
    const a = M.min(29, M.max(0, M.floor((lab[i * 3 + 1] + 0.3) / 0.02)));
    const b = M.min(29, M.max(0, M.floor((lab[i * 3 + 2] + 0.3) / 0.02)));
    return (L * 30 + a) * 30 + b;
  };
  const step = M.max(1, M.floor(n / 50000));
  for (let i = 0; i < n; i += step) {
    const k = key(i);
    bins.set(k, (bins.get(k) ?? 0) + 1);
  }
  let best = -1;
  let bestN = -1;
  for (const [k, c] of bins) {
    if (c > bestN || (c === bestN && k < best)) {
      best = k;
      bestN = c;
    }
  }
  let sL = 0;
  let sa = 0;
  let sb = 0;
  let cnt = 0;
  for (let i = 0; i < n; i += step) {
    if (key(i) !== best) continue;
    sL += lab[i * 3];
    sa += lab[i * 3 + 1];
    sb += lab[i * 3 + 2];
    cnt++;
  }
  const L0 = sL / cnt;
  const a0 = sa / cnt;
  const b0 = sb / cnt;
  const mask = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const da = lab[i * 3 + 1] - a0;
    const db = lab[i * 3 + 2] - b0;
    const dL = lab[i * 3] - L0;
    if (da * da + db * db < 0.035 * 0.035 && M.abs(dL) < 0.25) mask[i] = 1;
  }
  return mask;
}

/* ---------- Stage 2: the palette ---------- */

/** The palette fitted to a prepared picture. One per picture, crop and k. */
export interface PictureModel {
  prepared: PreparedPicture;
  /** The k that was asked for (2..8). */
  k: number;
  /** OKLab centroids, K * 3. Used for every distance. */
  centroids: Float32Array;
  /**
   * The colour shown for each cluster (swatch, hex, name), K * 3 OKLab: the yarn in
   * the light, not its shadows (see `displayColors`). Null until worked out.
   */
  display?: Float32Array;
  K: number;
  /** The cluster with the most source pixels (the background, usually). */
  dominant: number;
  /** Clusters folded into another because they were within `V2.mergeDistance`. */
  mergedColors: number;
  /** Source pixels per cluster. */
  counts: number[];
  /** Score cache for the analysis: `${W}x${H}|${tidy}` → score. */
  scores: Map<string, number>;
  /** The analysis "ideal": the source at 240 px on the long side, in cluster indices. Built on first use. */
  ideal?: { W: number; H: number; labels: Uint8Array };
  /** Source pixels in cluster indices. Built on first use. */
  labels?: Uint8Array;
}

/**
 * The palette colour for one pixel. Usually the nearest; but a pixel that is
 * much better explained as a blend of two palette colours (the soft edge of a
 * shape: tan and white blending can look like pale blue) takes the colour of
 * the blend it is closer to.
 */
export function classify(lab: Px, o: number, C: Float32Array, K: number, pairs: Float32Array = pairTable(C, K)): number {
  const L = lab[o];
  const A = lab[o + 1];
  const B = lab[o + 2];
  let best = 0;
  let bd = 1e30;
  for (let k = 0; k < K; k++) {
    const a = L - C[k * 3];
    const b = A - C[k * 3 + 1];
    const c = B - C[k * 3 + 2];
    const d = a * a + b * b + c * c;
    D2[k] = d;
    if (d < bd) {
      bd = d;
      best = k;
    }
  }
  return unmix(L, A, B, C, K, pairs, best, bd);
}

/** Squared distances from the pixel being classified to each centroid, filled in by the callers of `unmix`. */
const D2 = new Float64Array(8);

/**
 * The second half of `classify`, given the nearest centroid `best`, its squared distance
 * `bd`, and all the squared distances in `D2`.
 */
function unmix(L: number, A: number, B: number, C: Px, K: number, pairs: Px, best: number, bd: number): number {
  const margin = V2.mixMargin;
  if (bd <= margin * margin) return best;
  const d1 = M.sqrt(bd) - margin;
  let br = d1 * d1;
  let pick = best;
  let q = 0;
  for (let i = 0; i < K; i++) {
    if (i === best) {
      q += (K - i - 1) * 4;
      continue;
    }
    const px = L - C[i * 3];
    const py = A - C[i * 3 + 1];
    const pz = B - C[i * 3 + 2];
    for (let j = i + 1; j < K; j++, q += 4) {
      if (j === best) continue;
      const inv = pairs[q + 3];
      if (inv <= 0) continue;
      // A bound that changes no answer: a point on the segment is at most |Ci Cj| from
      // either end, so the squared distance to it is at least max(d_i², d_j²) - |Ci Cj|².
      // A pair that cannot beat `br`, with room to spare for rounding, is skipped.
      const far = (D2[i] > D2[j] ? D2[i] : D2[j]) - 1 / inv;
      if (far > br * 1.000001 + 1e-6) continue;
      const ux = pairs[q];
      const uy = pairs[q + 1];
      const uz = pairs[q + 2];
      const t = (px * ux + py * uy + pz * uz) * inv;
      if (t <= 0 || t >= 1) continue;
      const rx = px - t * ux;
      const ry = py - t * uy;
      const rz = pz - t * uz;
      const r2 = rx * rx + ry * ry + rz * rz;
      if (r2 < br) {
        br = r2;
        pick = t < 0.5 ? i : j;
      }
    }
  }
  return pick;
}

/** `classify`, also writing the plain nearest centroid to `out[0]` (one distance pass for both). */
function nearestAndClassify(pts: Px, o: number, C: Px, K: number, pairs: Px, out: Int32Array): number {
  const L = pts[o];
  const A = pts[o + 1];
  const B = pts[o + 2];
  let best = 0;
  let bd = 1e30;
  for (let k = 0; k < K; k++) {
    const a = L - C[k * 3];
    const b = A - C[k * 3 + 1];
    const c = B - C[k * 3 + 2];
    const d = a * a + b * b + c * c;
    D2[k] = d;
    if (d < bd) {
      bd = d;
      best = k;
    }
  }
  out[0] = best;
  return unmix(L, A, B, C, K, pairs, best, bd);
}

/** For `classify`: per pair of centroids (i < j), the vector from i to j and 1 / its squared length. */
export function pairTable(C: Float32Array, K: number): Float32Array {
  const out = new Float32Array(((K * (K - 1)) / 2) * 4);
  let q = 0;
  for (let i = 0; i < K; i++) {
    for (let j = i + 1; j < K; j++, q += 4) {
      const ux = C[j * 3] - C[i * 3];
      const uy = C[j * 3 + 1] - C[i * 3 + 1];
      const uz = C[j * 3 + 2] - C[i * 3 + 2];
      const uu = ux * ux + uy * uy + uz * uz;
      out[q] = ux;
      out[q + 1] = uy;
      out[q + 2] = uz;
      out[q + 3] = uu > 0 ? 1 / uu : 0;
    }
  }
  return out;
}

/** Lloyd iterations from the given centroids. Returns the counts. Empty clusters keep their centroid. */
function lloyd(pts: Px, m: number, C: Float32Array, K: number, iterations: number, L: Uint8Array): Uint32Array {
  let cnt = new Uint32Array(K);
  const blend = new Uint8Array(m);
  const nearOut = new Int32Array(1);
  for (let it = 0; it < iterations; it++) {
    let changed = false;
    // Exact float64 copies of the float32 centroids and pair table, for the hot loop.
    const pairs = new Float64Array(pairTable(C, K));
    const Cd = new Float64Array(C.subarray(0, K * 3));
    for (let i = 0; i < m; i++) {
      // Blend pixels (see `classify`) are labelled but do not pull the centroids.
      const k = nearestAndClassify(pts, i * 3, Cd, K, pairs, nearOut);
      const near = nearOut[0];
      blend[i] = k === near ? 0 : 1;
      if (k !== L[i] || it === 0) changed = true;
      L[i] = k;
    }
    const sum = new Float64Array(K * 3);
    const used = new Uint32Array(K);
    cnt = new Uint32Array(K);
    for (let i = 0; i < m; i++) {
      const k = L[i];
      cnt[k]++;
      if (blend[i]) continue;
      used[k]++;
      sum[k * 3] += pts[i * 3];
      sum[k * 3 + 1] += pts[i * 3 + 1];
      sum[k * 3 + 2] += pts[i * 3 + 2];
    }
    for (let k = 0; k < K; k++) {
      if (used[k]) {
        C[k * 3] = sum[k * 3] / used[k];
        C[k * 3 + 1] = sum[k * 3 + 1] / used[k];
        C[k * 3 + 2] = sum[k * 3 + 2] / used[k];
      }
    }
    if (!changed) break;
  }
  return cnt;
}

/** k-means++ seeding in OKLab with the fixed-seed PRNG, then Lloyd iterations. */
export function kmeansOklab(pts: Px, m: number, K: number, rnd: () => number = prng()): { C: Float32Array; L: Uint8Array; counts: Uint32Array } {
  const C = new Float32Array(K * 3);
  const D = new Float32Array(m).fill(1e30);
  const i0 = M.floor(rnd() * m);
  C.set(pts.subarray(i0 * 3, i0 * 3 + 3), 0);
  for (let k = 1; k < K; k++) {
    let sum = 0;
    for (let i = 0; i < m; i++) {
      const a = pts[i * 3] - C[(k - 1) * 3];
      const b = pts[i * 3 + 1] - C[(k - 1) * 3 + 1];
      const c = pts[i * 3 + 2] - C[(k - 1) * 3 + 2];
      const d = a * a + b * b + c * c;
      if (d < D[i]) D[i] = d;
      sum += D[i];
    }
    let t = rnd() * sum;
    let j = 0;
    for (; j < m - 1; j++) {
      t -= D[j];
      if (t <= 0) break;
    }
    C.set(pts.subarray(j * 3, j * 3 + 3), k * 3);
  }
  const L = new Uint8Array(m);
  const counts = lloyd(pts, m, C, K, V2.kmeansIterations, L);
  return { C, L, counts };
}

/**
 * Fits the palette, deterministically:
 *
 * 1. k-means++ in OKLab on up to `V2.fitPixels` flat source pixels (edges left out).
 * 2. Any two clusters closer than `V2.mergeDistance` are merged, re-assigning after each merge.
 * 3. Merging frees slots: each is offered to a new seed far from the colours already
 *    found, and the re-fit is kept if it found a new distinct colour.
 *
 * Throughout, a pixel that is a blend of two palette colours (see `classify`) is
 * labelled but does not pull the centroids, so the soft edges between colours do
 * not drag them, or take a slot of their own.
 */
export function fitPalette(prepared: PreparedPicture, k: number): PictureModel {
  const K0 = M.max(2, M.min(8, M.round(k)));
  const n = prepared.W * prepared.H;
  const rnd = prng();
  // Fit to the flat pixels, unless almost everything is edge (then use them all).
  const usable = new Uint8Array(n);
  let flatCount = 0;
  for (let i = 0; i < n; i++) flatCount += prepared.flat[i];
  const useFlat = flatCount >= n * 0.1;
  for (let i = 0; i < n; i++) usable[i] = useFlat ? prepared.flat[i] : 1;

  const shade: ShadeRule | null = prepared.weaving ? { lWeight: prepared.lWeight ?? 1, tolerance: V2.shadeTolerance, ratio: V2.shadeRatio } : null;
  const fit = fitOnce(prepared.lab, usable, n, K0, rnd, shade);
  const { cent, K, counts } = fit;
  let dominant = 0;
  for (let c = 1; c < K; c++) if (counts[c] > counts[dominant]) dominant = c;
  return {
    prepared,
    k: K0,
    centroids: cent,
    K,
    dominant,
    mergedColors: K0 - K,
    counts: Array.from(counts),
    scores: new Map(),
  };
}

/** Weaving mode: when two clusters are one yarn in light and shade (see `V2.shadeTolerance`). */
interface ShadeRule {
  /** Lightness in the clustered space is true lightness times this. */
  lWeight: number;
  tolerance: number;
  ratio: number;
}

/**
 * How far apart two centroids' chromaticities (a/L, b/L) are, or Infinity when their
 * lightness differs too much to be one yarn in light and shade.
 */
function shadeDistance(C: Float32Array, i: number, j: number, rule: ShadeRule): number {
  const Li = C[i * 3] / rule.lWeight;
  const Lj = C[j * 3] / rule.lWeight;
  const lo = M.min(Li, Lj);
  const hi = M.max(Li, Lj);
  if (!(lo > 0.05) || lo / hi < rule.ratio) return Infinity;
  const da = C[i * 3 + 1] / Li - C[j * 3 + 1] / Lj;
  const db = C[i * 3 + 2] / Li - C[j * 3 + 2] / Lj;
  return M.sqrt(da * da + db * db);
}

/** Steps 1 to 3 of `fitPalette` on the usable pixels. */
function fitOnce(
  lab: Float32Array,
  usable: Uint8Array,
  n: number,
  K0: number,
  rnd: () => number,
  shade: ShadeRule | null,
): { cent: Float32Array; K: number; counts: Uint32Array } {
  let size = 0;
  for (let i = 0; i < n; i++) size += usable[i];
  const pool = new Int32Array(size);
  for (let i = 0, o = 0; i < n; i++) if (usable[i]) pool[o++] = i;
  const m = M.min(size, V2.fitPixels);
  const pts32 = new Float32Array(m * 3);
  for (let i = 0; i < m; i++) {
    // All of them in order, or a fixed-seed random subset: a regular stride could line up with the weave.
    const j = pool[m === size ? i : M.floor(rnd() * size)];
    pts32.set(lab.subarray(j * 3, j * 3 + 3), i * 3);
  }
  // An exact float64 copy: reading doubles in the hot loops is faster.
  const pts = new Float64Array(pts32);
  // Several k-means++ starts (one PRNG, so still deterministic): a small colour, like a
  // few pale-blue stitches, is easy for one start to miss. Keep the start that found the
  // most distinct colours, then the tightest fit.
  let fit: { cent: Float32Array; K: number; counts: Uint32Array } | null = null;
  let fitCost = 0;
  for (let start = 0; start < V2.fitStarts; start++) {
    const first = kmeansOklab(pts, m, K0, rnd);
    let cand = mergeClose(pts, m, first.C, K0, first.counts, shade);
    for (let round = 0; round < 3 && cand.K < K0; round++) {
      const seeded = addSeeds(pts, m, cand.cent, cand.K, K0 - cand.K, rnd);
      const L2 = new Uint8Array(m);
      const counts = lloyd(pts, m, seeded, K0, V2.kmeansIterations, L2);
      const next = mergeClose(pts, m, seeded, K0, counts, shade);
      if (next.K <= cand.K) break;
      cand = next;
    }
    const cost = fitError(pts, m, cand.cent, cand.K);
    if (!fit || cand.K > fit.K || (cand.K === fit.K && cost < fitCost)) {
      fit = cand;
      fitCost = cost;
    }
    if (fit.K === K0) break;
  }
  return trade(pts, m, fit as { cent: Float32Array; K: number; counts: Uint32Array }, K0, shade);
}

/** Squared distance from point i to its nearest centroid. */
function nearestD2(pts: Px, i: number, C: Float32Array, K: number): number {
  let bd = 1e30;
  for (let k = 0; k < K; k++) {
    const a = pts[i * 3] - C[k * 3];
    const b = pts[i * 3 + 1] - C[k * 3 + 1];
    const c = pts[i * 3 + 2] - C[k * 3 + 2];
    const d = a * a + b * b + c * c;
    if (d < bd) bd = d;
  }
  return bd;
}

/** The fitted points far (more than `V2.tradeFar`) from every centroid. */
function farPoints(pts: Px, m: number, C: Float32Array, K: number): number[] {
  const far: number[] = [];
  const t = V2.tradeFar * V2.tradeFar;
  for (let i = 0; i < m; i++) if (nearestD2(pts, i, C, K) > t) far.push(i);
  return far;
}

/**
 * A small but clearly distinct colour beats a near-duplicate shade (a flower's yellow
 * centre against a second green). While at least `V2.tradeShare` of the fitted pixels
 * are far from every colour and the two closest colours are within `V2.tradeNear`,
 * merge that pair, seed the freed slot in the far pixels, and re-fit. A trade is kept
 * only when it leaves fewer far pixels. At most K rounds; deterministic.
 */
function trade(
  pts: Px,
  m: number,
  fit: { cent: Float32Array; K: number; counts: Uint32Array },
  K0: number,
  shade: ShadeRule | null,
): { cent: Float32Array; K: number; counts: Uint32Array } {
  let cur = fit;
  for (let round = 0; round < K0; round++) {
    const far = farPoints(pts, m, cur.cent, cur.K);
    if (far.length < m * V2.tradeShare || cur.K < 2) break;
    // The closest pair.
    let bi = -1;
    let bj = -1;
    let bd = V2.tradeNear * V2.tradeNear;
    for (let i = 0; i < cur.K; i++) {
      for (let j = i + 1; j < cur.K; j++) {
        const a = cur.cent[i * 3] - cur.cent[j * 3];
        const b = cur.cent[i * 3 + 1] - cur.cent[j * 3 + 1];
        const c = cur.cent[i * 3 + 2] - cur.cent[j * 3 + 2];
        const d = a * a + b * b + c * c;
        if (d < bd) {
          bd = d;
          bi = i;
          bj = j;
        }
      }
    }
    if (bi < 0) break;
    // The seed: the far pixel nearest the far pixels' mean (a real colour in the middle of them).
    const mean = [0, 0, 0];
    for (const i of far) for (let ch = 0; ch < 3; ch++) mean[ch] += pts[i * 3 + ch] / far.length;
    let seed = far[0];
    let sd = 1e30;
    for (const i of far) {
      const d = (pts[i * 3] - mean[0]) ** 2 + (pts[i * 3 + 1] - mean[1]) ** 2 + (pts[i * 3 + 2] - mean[2]) ** 2;
      if (d < sd) {
        sd = d;
        seed = i;
      }
    }
    const ni = cur.counts[bi];
    const nj = cur.counts[bj];
    const next = new Float32Array(cur.K * 3);
    for (let c = 0, o = 0; c < cur.K; c++) {
      if (c === bj) continue;
      if (c === bi) {
        for (let ch = 0; ch < 3; ch++) next[o * 3 + ch] = (cur.cent[bi * 3 + ch] * ni + cur.cent[bj * 3 + ch] * nj) / M.max(1, ni + nj);
      } else {
        next.set(cur.cent.subarray(c * 3, c * 3 + 3), o * 3);
      }
      o++;
    }
    next.set(pts.subarray(seed * 3, seed * 3 + 3), (cur.K - 1) * 3);
    const L = new Uint8Array(m);
    const counts = lloyd(pts, m, next, cur.K, V2.kmeansIterations, L);
    const cand = mergeClose(pts, m, next, cur.K, counts, shade);
    if (cand.K < cur.K || farPoints(pts, m, cand.cent, cand.K).length >= far.length) break;
    cur = cand;
  }
  return cur;
}

/** Mean squared distance of the points to their nearest centroid, leaving out blends (see `classify`). */
function fitError(pts: Px, m: number, C: Float32Array, K: number): number {
  let sum = 0;
  let n = 0;
  const pairs = pairTable(C, K);
  const nearOut = new Int32Array(1);
  for (let i = 0; i < m; i++) {
    const label = nearestAndClassify(pts, i * 3, C, K, pairs, nearOut);
    const k = nearOut[0];
    if (label !== k) continue;
    const a = pts[i * 3] - C[k * 3];
    const b = pts[i * 3 + 1] - C[k * 3 + 1];
    const c = pts[i * 3 + 2] - C[k * 3 + 2];
    sum += a * a + b * b + c * c;
    n++;
  }
  return n ? sum / n : 0;
}

/**
 * Merges the closest pair of clusters while any pair is within `V2.mergeDistance`, re-assigning
 * after each merge. With a shade rule (weaving mode), then also any pair that is one yarn in
 * light and shade, closest chromaticity first.
 */
function mergeClose(
  pts: Px,
  m: number,
  C: Float32Array,
  K0: number,
  counts0: Uint32Array,
  shade: ShadeRule | null = null,
): { cent: Float32Array; K: number; counts: Uint32Array } {
  let { cent, K, counts } = dropEmpty(C, K0, counts0);
  for (;;) {
    let bi = -1;
    let bj = -1;
    let bd = V2.mergeDistance * V2.mergeDistance;
    for (let i = 0; i < K; i++) {
      for (let j = i + 1; j < K; j++) {
        const a = cent[i * 3] - cent[j * 3];
        const b = cent[i * 3 + 1] - cent[j * 3 + 1];
        const c = cent[i * 3 + 2] - cent[j * 3 + 2];
        const d = a * a + b * b + c * c;
        if (d < bd) {
          bd = d;
          bi = i;
          bj = j;
        }
      }
    }
    if (bi < 0 && shade) {
      let best = shade.tolerance;
      for (let i = 0; i < K; i++) {
        for (let j = i + 1; j < K; j++) {
          const d = shadeDistance(cent, i, j, shade);
          if (d < best) {
            best = d;
            bi = i;
            bj = j;
          }
        }
      }
    }
    if (bi < 0) return { cent, K, counts };
    const ni = counts[bi];
    const nj = counts[bj];
    const next = new Float32Array((K - 1) * 3);
    let o = 0;
    for (let c = 0; c < K; c++) {
      if (c === bj) continue;
      if (c === bi) {
        for (let ch = 0; ch < 3; ch++) next[o * 3 + ch] = (cent[bi * 3 + ch] * ni + cent[bj * 3 + ch] * nj) / M.max(1, ni + nj);
      } else {
        next.set(cent.subarray(c * 3, c * 3 + 3), o * 3);
      }
      o++;
    }
    const L2 = new Uint8Array(m);
    const c2 = lloyd(pts, m, next, K - 1, 4, L2);
    ({ cent, K, counts } = dropEmpty(next, K - 1, c2));
  }
}

/** `extra` more centroids after the K given, each picked k-means++ style (probability ∝ squared distance to the nearest centroid). */
function addSeeds(pts: Px, m: number, C: Float32Array, K: number, extra: number, rnd: () => number): Float32Array {
  const out = new Float32Array((K + extra) * 3);
  out.set(C.subarray(0, K * 3));
  const D = new Float32Array(m).fill(1e30);
  for (let k = 0; k < K + extra - 1; k++) {
    let sum = 0;
    for (let i = 0; i < m; i++) {
      const a = pts[i * 3] - out[k * 3];
      const b = pts[i * 3 + 1] - out[k * 3 + 1];
      const c = pts[i * 3 + 2] - out[k * 3 + 2];
      const d = a * a + b * b + c * c;
      if (d < D[i]) D[i] = d;
      if (k >= K - 1) sum += D[i];
    }
    if (k < K - 1) continue;
    let t = rnd() * sum;
    let j = 0;
    for (; j < m - 1; j++) {
      t -= D[j];
      if (t <= 0) break;
    }
    out.set(pts.subarray(j * 3, j * 3 + 3), (k + 1) * 3);
  }
  return out;
}

function dropEmpty(cent: Float32Array, K: number, counts: Uint32Array): { cent: Float32Array; K: number; counts: Uint32Array } {
  const keep: number[] = [];
  for (let c = 0; c < K; c++) if (counts[c] > 0) keep.push(c);
  if (keep.length === K) return { cent, K, counts };
  const next = new Float32Array(keep.length * 3);
  keep.forEach((c, i) => next.set(cent.subarray(c * 3, c * 3 + 3), i * 3));
  return { cent: next, K: keep.length, counts: Uint32Array.from(keep.map((c) => counts[c])) };
}

/**
 * The colour to show for each cluster: the median OKLab (per channel) of its flat
 * pixels in the lighter half of the cluster, so a raised stitch's shaded side does
 * not darken its yarn colour. Falls back to the centroid for a cluster with no flat
 * pixels. Cached on the model; clustering and assignment still use the centroids.
 * In weaving mode the pixels are read from the photo before texture removal (the lit
 * tops of the yarn), in true lightness.
 */
export function displayColors(model: PictureModel): Float32Array {
  if (model.display) return model.display;
  const { flat, W, H } = model.prepared;
  // Weaving mode: the photo before texture removal, in true lightness.
  const lab = model.prepared.display ?? model.prepared.lab;
  const n = W * H;
  const labels = sourceLabels(model);
  const K = model.K;
  const out = Float32Array.from(model.centroids.subarray(0, K * 3));
  const lw = model.prepared.lWeight ?? 1;
  for (let c = 0; c < K; c++) out[c * 3] /= lw;
  const sizes = new Uint32Array(K);
  for (let i = 0; i < n; i++) if (flat[i]) sizes[labels[i]]++;
  for (let c = 0; c < K; c++) {
    if (sizes[c] === 0) continue;
    // At most ~20000 pixels per cluster, evenly strided (deterministic).
    const step = M.max(1, M.floor(sizes[c] / 20000));
    const Ls: number[] = [];
    const idx: number[] = [];
    for (let i = 0, seen = 0; i < n; i++) {
      if (!flat[i] || labels[i] !== c) continue;
      if (seen++ % step) continue;
      Ls.push(lab[i * 3]);
      idx.push(i);
    }
    const sortedL = Float32Array.from(Ls).sort();
    // Picture mode: the lit half. Weaving mode: the middle-to-lit pixels (60th to 90th
    // percentile of lightness), leaving out the shade and the sheen on the yarn's top,
    // which is pale and grey.
    const weaving = !!model.prepared.weaving;
    const lo = sortedL[M.floor((sortedL.length - 1) * (weaving ? V2.weavingDisplayFrom : 0.5))];
    const hi = weaving ? sortedL[M.floor((sortedL.length - 1) * V2.weavingDisplayTo)] : Infinity;
    const chans: number[][] = [[], [], []];
    for (const i of idx) {
      if (lab[i * 3] < lo || lab[i * 3] > hi) continue;
      chans[0].push(lab[i * 3]);
      chans[1].push(lab[i * 3 + 1]);
      chans[2].push(lab[i * 3 + 2]);
    }
    for (let ch = 0; ch < 3; ch++) {
      const v = Float32Array.from(chans[ch]).sort();
      if (v.length) out[c * 3 + ch] = v[v.length >> 1];
    }
  }
  model.display = out;
  return out;
}

/** Every source pixel's cluster (cached on the model). */
export function sourceLabels(model: PictureModel): Uint8Array {
  if (model.labels) return model.labels;
  const { lab, W, H } = model.prepared;
  const n = W * H;
  const L = new Uint8Array(n);
  const pairs = pairTable(model.centroids, model.K);
  for (let i = 0; i < n; i++) L[i] = classify(lab, i * 3, model.centroids, model.K, pairs);
  model.labels = L;
  return L;
}

/* ---------- Stage 3: the grid ---------- */

/**
 * Cluster per cell (not yet sorted into a palette). Each cell takes the most
 * common cluster among the source pixels it covers (the source is up to 480 px wide,
 * so 4 x 4 of them per cell at 120 warps and 20 x 20 at 24; at least one).
 * Ties go to the cluster farther (ΔE_OK) from the dominant colour, so small
 * features survive. Then tidied, when asked.
 */
export function voteGrid(model: PictureModel, W: number, H: number, tidy: boolean): Uint8Array {
  const { W: sw, H: sh } = model.prepared;
  const labels = sourceLabels(model);
  const K = model.K;
  const C = model.centroids;
  const far = new Float32Array(K);
  const d0 = model.dominant;
  for (let c = 0; c < K; c++) {
    const a = C[c * 3] - C[d0 * 3];
    const b = C[c * 3 + 1] - C[d0 * 3 + 1];
    const e = C[c * 3 + 2] - C[d0 * 3 + 2];
    far[c] = a * a + b * b + e * e;
  }
  const span = (i: number, n: number, src: number): [number, number] => {
    const a = M.floor((i * src) / n);
    const b = M.max(a + 1, M.floor(((i + 1) * src) / n));
    return [M.min(a, src - 1), M.min(b, src)];
  };
  const xs = Array.from({ length: W }, (_, x) => span(x, W, sw));
  const grid = new Uint8Array(W * H);
  const votes = new Uint32Array(K);
  for (let y = 0; y < H; y++) {
    const [y0, y1] = span(y, H, sh);
    for (let x = 0; x < W; x++) {
      const [x0, x1] = xs[x];
      votes.fill(0);
      for (let yy = y0; yy < y1; yy++) {
        const row = yy * sw;
        for (let xx = x0; xx < x1; xx++) votes[labels[row + xx]]++;
      }
      let best = 0;
      for (let c = 1; c < K; c++) {
        if (votes[c] > votes[best] || (votes[c] === votes[best] && far[c] > far[best])) best = c;
      }
      grid[y * W + x] = best;
    }
  }
  if (tidy) tidyGrid(grid, W, H);
  return grid;
}

/** Turns cluster indices into a PictureGrid: unused colours dropped, sorted by count, named. */
export function toPictureGrid(model: PictureModel, cells: Uint8Array, W: number, H: number): PictureGrid {
  const K = model.K;
  const cnt = new Array<number>(K).fill(0);
  for (let i = 0; i < W * H; i++) cnt[cells[i]]++;
  const order: number[] = [];
  for (let c = 0; c < K; c++) if (cnt[c] > 0) order.push(c);
  order.sort((a, b) => cnt[b] - cnt[a]);
  const remap = new Uint8Array(K);
  order.forEach((c, j) => {
    remap[c] = j;
  });
  const grid = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) grid[i] = remap[cells[i]];
  const used: Record<string, number> = {};
  const palette: PaletteColor[] = order.map((c) => {
    const D = displayColors(model);
    const rgb = oklabToRgb([D[c * 3], D[c * 3 + 1], D[c * 3 + 2]]);
    let name = nameColor(rgb);
    used[name] = (used[name] || 0) + 1;
    if (used[name] > 1) name += ' ' + used[name];
    return { rgb, hex: hex(rgb), name, count: cnt[c] };
  });
  return { W, H, grid, palette };
}

/** The grid for a fitted palette at W x H. */
export function gridFromModel(model: PictureModel, W: number, H: number, tidy: boolean): PictureGrid {
  return toPictureGrid(model, voteGrid(model, W, H, tidy), W, H);
}

/**
 * The whole v2 pipeline in one call: source pixels (sw x sh, r, g, b 0..255)
 * to a W x H grid of at most k colours.
 */
export function quantizeV2(
  px: Float32Array,
  sw: number,
  sh: number,
  W: number,
  H: number,
  k: number,
  tidy: boolean,
  opts: PrepareOptions = {},
): PictureGrid & { lightingCorrected: boolean; mergedColors: number } {
  const model = fitPalette(preparePicture(px, sw, sh, opts), k);
  return { ...gridFromModel(model, W, H, tidy), lightingCorrected: model.prepared.lightingCorrected, mergedColors: model.mergedColors };
}
