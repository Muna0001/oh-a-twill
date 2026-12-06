/**
 * Repeating patterns in photos of weavings (docs/briefs/picture-v4.md, parts A to C).
 *
 * Woven patterns are almost always repeats. Each cell of a coarse grid laid over a photo of a
 * finely woven pattern lands on an arbitrary mix of float and ground, and nothing ties the
 * repeats together. So instead:
 *
 *   A. `findRepeat`: the lattice of the repeat, from the autocorrelation of the cluster labels
 *      (rectangular, or centred: half-drop and diamond lattices).
 *   B. `cleanMotif`: every copy folded into one repeat (a vote per motif pixel), then its mirror
 *      and half-turn symmetries found and enforced.
 *   C. `repeatGrid`: the motif rasterised once at the repeat's size in cells, its symmetries
 *      enforced cell for cell, isolated cells tidied, and tiled across the grid, so every
 *      repeat is woven the same.
 *
 * Pure and deterministic.
 */
import { LIMITS } from '../types';
import { ANALYSIS, fidelity, levelFor, type AnalysisReason, type AnalyzeOptions, type PictureAnalysis } from './analyze';
import { resampleArea } from './resample';
import { autoRows } from './sample';
import { deltaE } from './oklab';
import { displayColors, sourceLabels, type PictureModel } from './v2';

/** A local alias: looking up the global `Math` in a hot loop is slow in some sandboxes (Jest's VM). */
const M = Math;

/* ---------- FFT ---------- */

/** In-place radix-2 FFT of n complex values (n a power of two). `inverse` leaves the 1/n out. */
function fft(re: Float64Array, im: Float64Array, inverse: boolean): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      let t = re[i];
      re[i] = re[j];
      re[j] = t;
      t = im[i];
      im[i] = im[j];
      im[j] = t;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = ((inverse ? 2 : -2) * M.PI) / len;
    const wr = M.cos(ang);
    const wi = M.sin(ang);
    const half = len >> 1;
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < half; k++) {
        const a = i + k;
        const b = a + half;
        const xr = re[b] * cr - im[b] * ci;
        const xi = re[b] * ci + im[b] * cr;
        re[b] = re[a] - xr;
        im[b] = im[a] - xi;
        re[a] += xr;
        im[a] += xi;
        const t = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = t;
      }
    }
  }
}

/** 2D FFT of an nx x ny complex array (row-major), in place. */
function fft2(re: Float64Array, im: Float64Array, nx: number, ny: number, inverse: boolean): void {
  const rr = new Float64Array(nx);
  const ri = new Float64Array(nx);
  for (let y = 0; y < ny; y++) {
    rr.set(re.subarray(y * nx, y * nx + nx));
    ri.set(im.subarray(y * nx, y * nx + nx));
    fft(rr, ri, inverse);
    re.set(rr, y * nx);
    im.set(ri, y * nx);
  }
  const cr = new Float64Array(ny);
  const ci = new Float64Array(ny);
  for (let x = 0; x < nx; x++) {
    for (let y = 0; y < ny; y++) {
      cr[y] = re[y * nx + x];
      ci[y] = im[y * nx + x];
    }
    fft(cr, ci, inverse);
    for (let y = 0; y < ny; y++) {
      re[y * nx + x] = cr[y];
      im[y * nx + x] = ci[y];
    }
  }
}

const pow2 = (v: number): number => {
  let n = 1;
  while (n < v) n <<= 1;
  return n;
};

/**
 * Normalised autocorrelation of the K one-hot cluster maps of `labels` (w x h), summed:
 * r(dx, dy) for |dx| < w, |dy| < h, as the share of the overlap that agrees beyond chance
 * (1 at the origin). Returned on a (2w - 1) x (2h - 1) grid centred on lag 0.
 */
export function labelAutocorrelation(maps: Float32Array, w: number, h: number, K: number): { r: Float64Array; rw: number; rh: number } {
  const nx = pow2(2 * w);
  const ny = pow2(2 * h);
  const pr = new Float64Array(nx * ny);
  const re = new Float64Array(nx * ny);
  const im = new Float64Array(nx * ny);
  for (let c = 0; c < K; c++) {
    re.fill(0);
    im.fill(0);
    let mean = 0;
    for (let i = 0; i < w * h; i++) mean += maps[i * K + c];
    mean /= w * h;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) re[y * nx + x] = maps[(y * w + x) * K + c] - mean;
    fft2(re, im, nx, ny, false);
    for (let i = 0; i < nx * ny; i++) pr[i] += re[i] * re[i] + im[i] * im[i];
  }
  im.fill(0);
  fft2(pr, im, nx, ny, true);
  const rw = 2 * w - 1;
  const rh = 2 * h - 1;
  const r = new Float64Array(rw * rh);
  const zero = pr[0] / (w * h);
  for (let dy = -(h - 1); dy < h; dy++) {
    for (let dx = -(w - 1); dx < w; dx++) {
      const v = pr[((dy + ny) % ny) * nx + ((dx + nx) % nx)];
      const overlap = (w - M.abs(dx)) * (h - M.abs(dy));
      r[(dy + h - 1) * rw + dx + w - 1] = zero > 0 ? v / overlap / zero : 0;
    }
  }
  return { r, rw, rh };
}

/** One-hot fraction maps of `labels` (W x H, K clusters) at `side` px on the long side. */
export function labelMaps(labels: Uint8Array, W: number, H: number, K: number, side: number): { maps: Float32Array; w: number; h: number; scale: number } {
  const s = M.min(1, side / M.max(W, H));
  const w = M.max(1, M.round(W * s));
  const h = M.max(1, M.round(H * s));
  const one = new Float32Array(W * H * K);
  for (let i = 0; i < W * H; i++) one[i * K + labels[i]] = 1;
  return { maps: resampleArea(one, W, H, w, h, K), w, h, scale: w / W };
}


/* ---------- A. The lattice ---------- */

/** Tunables, exported so tests and tools can name them. */
export const REPEAT = {
  /** The labels are read at this size on the long side. */
  side: 256,
  /** At least this many repeats each way inside the crop. */
  minRepeats: 1.5,
  /** At most this many: anything finer is texture, not a pattern. */
  maxRepeats: 8,
  /** Autocorrelation peaks below this are not looked at. */
  peakFloor: 0.1,
  /** The strongest peaks paired up into candidate lattices. */
  candidates: 12,
  /** A lattice needs at least this many of its points inside the window. */
  minPoints: 4,
  /** The finest lattice scoring at least this share of the best score is taken. */
  finer: 0.8,
  /** Below this confidence (the lattice's mean autocorrelation), no repeat. */
  minConfidence: 0.35,
  /** A vector within this slope (dy / dx) of an axis is snapped to it. */
  axisSlope: 0.1,
  /**
   * Each symmetry whose agreement beyond chance (Cohen's kappa over the motif's pixels) is at
   * least this is enforced.
   */
  symmetry: 0.85,
  /** Fewer cells than this across one repeat is too coarse to read. */
  minCells: 10,
  /** Cells per repeat are snapped to whole repeats when that changes them by at most this share. */
  snapCells: 0.08,
  /** Warp suggestions: the range, and how many. */
  minWarps: 16,
  maxWarps: 120,
  suggestions: 3,
  /** Repeat mode is rated against its own clean motif; below this it is too detailed. */
  tileFidelity: 0.75,
} as const;

export type RepeatKind = 'rectangular' | 'centred';

/** A repeating pattern's lattice, in pixels of the labels given to `findRepeat`. */
export interface RepeatLattice {
  /** The two shortest lattice vectors, snapped to the axes (centred: the two half diagonals). */
  a: [number, number];
  b: [number, number];
  /** 0..1: the mean normalised autocorrelation at the lattice points. */
  confidence: number;
  /** Rectangular (repeats in a grid) or centred (every other row of repeats offset by half: half-drop, diamonds). */
  kind: RepeatKind;
  /** The repeat's width and height (the rectangle that tiles the picture, snapped to the axes). */
  width: number;
  height: number;
  /** Repeats across and down the labels (width / repeat width). */
  across: number;
  down: number;
  /** The measured (not snapped) periods across and down: the motif is folded along these. */
  u: [number, number];
  v: [number, number];
}

/** The highest r within 1 px of (dx, dy). */
function rNear(r: Float64Array, rw: number, rh: number, w: number, h: number, dx: number, dy: number): number {
  const cx = M.round(dx) + w - 1;
  const cy = M.round(dy) + h - 1;
  let best = -Infinity;
  for (let y = cy - 1; y <= cy + 1; y++) for (let x = cx - 1; x <= cx + 1; x++) if (x >= 0 && y >= 0 && x < rw && y < rh) best = M.max(best, r[y * rw + x]);
  return best;
}

/** The peak near (dx, dy) to sub-pixel accuracy (local maximum within 2 px, then a parabola each way). */
function refinePeak(r: Float64Array, rw: number, rh: number, w: number, h: number, dx: number, dy: number): [number, number] {
  let bx = M.round(dx) + w - 1;
  let by = M.round(dy) + h - 1;
  const at = (x: number, y: number) => (x >= 0 && y >= 0 && x < rw && y < rh ? r[y * rw + x] : -Infinity);
  for (let step = 0; step < 4; step++) {
    let nx = bx;
    let ny = by;
    for (let y = by - 1; y <= by + 1; y++) for (let x = bx - 1; x <= bx + 1; x++) if (at(x, y) > at(nx, ny)) [nx, ny] = [x, y];
    if (nx === bx && ny === by) break;
    [bx, by] = [nx, ny];
  }
  const para = (a: number, b: number, c: number) => {
    const den = a - 2 * b + c;
    return den < 0 && Number.isFinite(a) && Number.isFinite(c) ? M.max(-0.5, M.min(0.5, (0.5 * (a - c)) / den)) : 0;
  };
  const fx = para(at(bx - 1, by), at(bx, by), at(bx + 1, by));
  const fy = para(at(bx, by - 1), at(bx, by), at(bx, by + 1));
  return [bx - (w - 1) + fx, by - (h - 1) + fy];
}

interface Candidate {
  a: [number, number];
  b: [number, number];
  score: number;
  area: number;
}

/** Candidate lattices from the strongest autocorrelation peaks, each scored by its mean r. */
function latticeCandidates(r: Float64Array, rw: number, rh: number, w: number, h: number): Candidate[] {
  const mx = M.floor(w / REPEAT.minRepeats);
  const my = M.floor(h / REPEAT.minRepeats);
  const minLag = M.min(w, h) / REPEAT.maxRepeats;
  const peaks: { dx: number; dy: number; v: number }[] = [];
  // Half the plane (r is symmetric): dy > 0, or dy = 0 and dx > 0.
  for (let dy = 0; dy <= my; dy++) {
    for (let dx = -mx; dx <= mx; dx++) {
      if (dy === 0 && dx <= 0) continue;
      if (dx * dx + dy * dy < minLag * minLag) continue;
      const v = r[(dy + h - 1) * rw + dx + w - 1];
      if (!(v > REPEAT.peakFloor)) continue;
      let ok = true;
      for (let a = -2; a <= 2 && ok; a++) {
        for (let b = -2; b <= 2; b++) {
          if (!a && !b) continue;
          const yy = dy + a + h - 1;
          const xx = dx + b + w - 1;
          if (yy < 0 || yy >= rh || xx < 0 || xx >= rw) continue;
          const u = r[yy * rw + xx];
          // A plateau's first pixel (scan order) is its peak.
          if (u > v || (u === v && (a < 0 || (a === 0 && b < 0)))) {
            ok = false;
            break;
          }
        }
      }
      if (ok) peaks.push({ dx, dy, v });
    }
  }
  peaks.sort((p, q) => q.v - p.v || p.dy - q.dy || p.dx - q.dx);
  const top = peaks.slice(0, REPEAT.candidates);
  const out: Candidate[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < top.length; i++) {
    for (let j = i + 1; j < top.length; j++) {
      let a: [number, number] = [top[i].dx, top[i].dy];
      let b: [number, number] = [top[j].dx, top[j].dy];
      const area = M.abs(a[0] * b[1] - a[1] * b[0]);
      if (area < minLag * minLag) continue;
      // Gauss reduction: the two shortest vectors of the lattice.
      for (let it = 0; it < 32; it++) {
        if (a[0] * a[0] + a[1] * a[1] > b[0] * b[0] + b[1] * b[1]) [a, b] = [b, a];
        const mu = M.round((a[0] * b[0] + a[1] * b[1]) / (a[0] * a[0] + a[1] * a[1]));
        if (mu === 0) break;
        b = [b[0] - mu * a[0], b[1] - mu * a[1]];
      }
      // One sign per vector (the upper half plane), so the same lattice is scored once.
      const up = (v: [number, number]): [number, number] => (v[1] < 0 || (v[1] === 0 && v[0] < 0) ? [-v[0], -v[1]] : v);
      a = up(a);
      b = up(b);
      if (a[0] > b[0]) [a, b] = [b, a];
      const key = `${a}|${b}`;
      if (seen.has(key)) continue;
      seen.add(key);
      let sum = 0;
      let n = 0;
      for (let p = -8; p <= 8; p++) {
        for (let q = -8; q <= 8; q++) {
          const dx = p * a[0] + q * b[0];
          const dy = p * a[1] + q * b[1];
          if (dy < 0 || (dy === 0 && dx <= 0)) continue;
          if (M.abs(dx) > mx || dy > my) continue;
          sum += rNear(r, rw, rh, w, h, dx, dy);
          n++;
        }
      }
      if (n < REPEAT.minPoints) continue;
      out.push({ a, b, score: sum / n, area });
    }
  }
  return out;
}

/**
 * The repeat of a picture's cluster labels (W x H; `K` clusters), or null when it does not
 * clearly repeat at least `REPEAT.minRepeats` times each way. Deterministic.
 *
 * The labels are read as one-hot maps at `REPEAT.side` px on the long side; their summed
 * autocorrelation (by FFT, normalised by the overlap) peaks at every lattice vector. The
 * strongest peaks are paired into candidate lattices, each scored by the mean
 * autocorrelation over its points inside the window, and the finest lattice scoring at least
 * `REPEAT.finer` of the best is taken (a coarser one, a superlattice, scores as well; a finer
 * one, half a repeat, scores worse). Its periods across and down are its shortest vectors within
 * `REPEAT.axisSlope` of each axis: one lattice point per repeat is rectangular, two (the
 * second in the middle) is centred.
 */
export function findRepeat(labels: Uint8Array, W: number, H: number, K?: number): RepeatLattice | null {
  let k = K ?? 0;
  if (K === undefined) for (let i = 0; i < W * H; i++) k = M.max(k, labels[i] + 1);
  if (k < 2 || W < 16 || H < 16) return null;
  const { maps, w, h, scale } = labelMaps(labels, W, H, k, REPEAT.side);
  const { r, rw, rh } = labelAutocorrelation(maps, w, h, k);
  const cands = latticeCandidates(r, rw, rh, w, h);
  if (cands.length === 0) return null;
  let best = 0;
  for (const c of cands) best = M.max(best, c.score);
  // The best, then while a clearly finer lattice (under 3/4 of the area: half the cells or
  // fewer) scores well enough, the best of those.
  const better = (c: Candidate, p: Candidate | null) => !p || c.score > p.score || (c.score === p.score && c.area < p.area);
  let pick: Candidate | null = null;
  for (const c of cands) if (better(c, pick)) pick = c;
  for (;;) {
    let finer: Candidate | null = null;
    for (const c of cands) if (pick && c.area < pick.area * 0.75 && c.score >= REPEAT.finer * best && better(c, finer)) finer = c;
    if (!finer) break;
    pick = finer;
  }
  if (!pick || pick.score < REPEAT.minConfidence) return null;
  const { a, b } = pick;
  // The shortest lattice vectors near each axis.
  let U: [number, number] | null = null;
  let V: [number, number] | null = null;
  for (let p = -4; p <= 4; p++) {
    for (let q = -4; q <= 4; q++) {
      const dx = p * a[0] + q * b[0];
      const dy = p * a[1] + q * b[1];
      if (dx > 0 && M.abs(dy) <= REPEAT.axisSlope * dx && (!U || dx < U[0])) U = [dx, dy];
      if (dy > 0 && M.abs(dx) <= REPEAT.axisSlope * dy && (!V || dy < V[1])) V = [dx, dy];
    }
  }
  if (!U || !V) return null;
  const index = M.abs(U[0] * V[1] - U[1] * V[0]) / pick.area;
  const kind: RepeatKind | null = M.abs(index - 1) < 0.05 ? 'rectangular' : M.abs(index - 2) < 0.05 ? 'centred' : null;
  if (!kind) return null;
  const Ur = refinePeak(r, rw, rh, w, h, U[0], U[1]);
  const Vr = refinePeak(r, rw, rh, w, h, V[0], V[1]);
  const P = M.hypot(Ur[0], Ur[1]);
  const Q = M.hypot(Vr[0], Vr[1]);
  const across = w / P;
  const down = h / Q;
  if (across < REPEAT.minRepeats || down < REPEAT.minRepeats || across > REPEAT.maxRepeats || down > REPEAT.maxRepeats) return null;
  const s = 1 / scale;
  const width = P * s;
  const height = Q * s;
  const ab: [[number, number], [number, number]] =
    kind === 'rectangular'
      ? [
          [width, 0],
          [0, height],
        ]
      : [
          [width / 2, height / 2],
          [-width / 2, height / 2],
        ];
  return {
    a: ab[0],
    b: ab[1],
    confidence: pick.score,
    kind,
    width,
    height,
    across: W / width,
    down: H / height,
    u: [Ur[0] * s, Ur[1] * s],
    v: [Vr[0] * s, Vr[1] * s],
  };
}

/* ---------- B. The clean motif ---------- */

/** Which symmetries a motif has (mirrored left to right, top to bottom, turned half a turn). */
export interface Symmetries {
  mirrorX: boolean;
  mirrorY: boolean;
  rotate180: boolean;
}

/**
 * One repeat, folded from every copy in the picture: `mw` x `mh` motif pixels (one per
 * source pixel of the repeat), periodic. Motif pixel (0, 0) is at the picture's top left.
 */
export interface Motif {
  mw: number;
  mh: number;
  K: number;
  /** Votes per motif pixel and cluster (mw * mh * K), after the symmetries are enforced. */
  votes: Float32Array;
  /** The winning cluster per motif pixel. */
  labels: Uint8Array;
  centred: boolean;
  /** The symmetries found, with how well each agreed before it was enforced (Cohen's kappa: 1 exact, 0 chance). */
  symmetry: Symmetries;
  agreement: { mirrorX: number; mirrorY: number; rotate180: number };
  /**
   * The symmetry centre in motif pixels (a mirror axis x = cx, y = cy, or the half-turn's
   * centre): a multiple of 0.5. NaN when there is none that way.
   */
  cx: number;
  cy: number;
}

const mod = (a: number, n: number): number => ((a % n) + n) % n;

/** The winning cluster per pixel (ties to the lower index). */
function argmax(votes: Float32Array, n: number, K: number): Uint8Array {
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    let best = 0;
    for (let c = 1; c < K; c++) if (votes[i * K + c] > votes[i * K + best]) best = c;
    out[i] = best;
  }
  return out;
}

/**
 * Folds the labels into one repeat: every pixel votes for its place in the repeat (its
 * position along the measured periods `u` and `v`, modulo one), so every copy counts and
 * the noise of each one evens out. A centred lattice also votes half a repeat across and down.
 */
export function foldLabels(labels: Uint8Array, W: number, H: number, K: number, lat: RepeatLattice): { mw: number; mh: number; votes: Float32Array } {
  const mw = M.max(4, M.round(lat.width));
  const mh = M.max(4, M.round(lat.height));
  const [ux, uy] = lat.u;
  const [vx, vy] = lat.v;
  const det = ux * vy - uy * vx;
  const ia = vy / det;
  const ib = -vx / det;
  const ic = -uy / det;
  const id = ux / det;
  const votes = new Float32Array(mw * mh * K);
  const centred = lat.kind === 'centred';
  for (let y = 0; y < H; y++) {
    const py = y + 0.5;
    for (let x = 0; x < W; x++) {
      const px = x + 0.5;
      let fa = ia * px + ib * py;
      let fb = ic * px + id * py;
      fa -= M.floor(fa);
      fb -= M.floor(fb);
      const c = labels[y * W + x];
      const i = M.min(mw - 1, M.floor(fa * mw));
      const j = M.min(mh - 1, M.floor(fb * mh));
      votes[(j * mw + i) * K + c]++;
      if (centred) {
        const i2 = (i + (mw >> 1)) % mw;
        const j2 = (j + (mh >> 1)) % mh;
        votes[(j2 * mw + i2) * K + c]++;
      }
    }
  }
  // A motif pixel no source pixel landed on (sheared periods) takes its neighbours' votes.
  const filled = Float32Array.from(votes);
  for (let j = 0; j < mh; j++) {
    for (let i = 0; i < mw; i++) {
      const o = (j * mw + i) * K;
      let t = 0;
      for (let c = 0; c < K; c++) t += votes[o + c];
      if (t > 0) continue;
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) for (let c = 0; c < K; c++) filled[o + c] += votes[(mod(j + dj, mh) * mw + mod(i + di, mw)) * K + c];
    }
  }
  return { mw, mh, votes: filled };
}

/** A map of motif pixels to their mirror (`kind` 0: left to right about x = k / 2; 1: top to bottom). */
function mirrorIndex(mw: number, mh: number, kind: 0 | 1, k: number): Int32Array {
  const map = new Int32Array(mw * mh);
  for (let j = 0; j < mh; j++) {
    for (let i = 0; i < mw; i++) {
      const ii = kind === 0 ? mod(k - i - 1, mw) : i;
      const jj = kind === 1 ? mod(k - j - 1, mh) : j;
      map[j * mw + i] = jj * mw + ii;
    }
  }
  return map;
}

/** Share of the pixels that keep their label under the map. */
function agreementOf(labels: Uint8Array, map: Int32Array): number {
  let same = 0;
  for (let i = 0; i < map.length; i++) if (labels[i] === labels[map[i]]) same++;
  return same / map.length;
}

/** The best mirror axis (as k: the axis is at k / 2) left to right (`kind` 0) or top to bottom (1), and its agreement. */
function bestMirror(labels: Uint8Array, mw: number, mh: number, kind: 0 | 1): { k: number; agree: number } {
  const n = kind === 0 ? mw : mh;
  let best = { k: 0, agree: -1 };
  const col = new Int32Array(n);
  for (let k = 0; k < 2 * n; k++) {
    for (let i = 0; i < n; i++) col[i] = mod(k - i - 1, n);
    let same = 0;
    if (kind === 0) {
      for (let j = 0; j < mh; j++) {
        const row = j * mw;
        for (let i = 0; i < mw; i++) if (labels[row + i] === labels[row + col[i]]) same++;
      }
    } else {
      for (let j = 0; j < mh; j++) {
        const row = j * mw;
        const row2 = col[j] * mw;
        for (let i = 0; i < mw; i++) if (labels[row + i] === labels[row2 + i]) same++;
      }
    }
    const agree = same / (mw * mh);
    if (agree > best.agree + 1e-12) best = { k, agree };
  }
  return best;
}

/** The best half-turn centre (kx / 2, ky / 2), searched coarse to fine. */
function bestRotation(labels: Uint8Array, mw: number, mh: number): { kx: number; ky: number; agree: number } {
  const map = new Int32Array(mw * mh);
  const score = (kx: number, ky: number): number => {
    for (let j = 0; j < mh; j++) {
      const jj = mod(ky - j - 1, mh) * mw;
      for (let i = 0; i < mw; i++) map[j * mw + i] = jj + mod(kx - i - 1, mw);
    }
    return agreementOf(labels, map);
  };
  // Coarse: every `step` half pixels; then the neighbourhood of the best.
  const step = M.max(1, M.round(M.max(mw, mh) / 24));
  let best = { kx: 0, ky: 0, agree: -1 };
  for (let ky = 0; ky < 2 * mh; ky += step) {
    for (let kx = 0; kx < 2 * mw; kx += step) {
      const a = score(kx, ky);
      if (a > best.agree + 1e-12) best = { kx, ky, agree: a };
    }
  }
  const c = best;
  for (let ky = c.ky - step; ky <= c.ky + step; ky++) {
    for (let kx = c.kx - step; kx <= c.kx + step; kx++) {
      const a = score(mod(kx, 2 * mw), mod(ky, 2 * mh));
      if (a > best.agree + 1e-12) best = { kx: mod(kx, 2 * mw), ky: mod(ky, 2 * mh), agree: a };
    }
  }
  return best;
}

/**
 * The orbits of a group of pixel maps on n pixels: for each pixel, the smallest index in its
 * orbit, and the members. The group is generated by `maps` (closure by repeated application).
 */
function orbits(n: number, maps: Int32Array[]): Int32Array {
  const root = new Int32Array(n).fill(-1);
  const stack: number[] = [];
  for (let s = 0; s < n; s++) {
    if (root[s] >= 0) continue;
    const members: number[] = [s];
    root[s] = s;
    stack.push(s);
    while (stack.length) {
      const p = stack.pop() as number;
      for (const m of maps) {
        const q = m[p];
        if (root[q] < 0) {
          root[q] = s;
          members.push(q);
          stack.push(q);
        }
      }
    }
  }
  return root;
}

/** Sums `votes` (n x K) over each orbit and gives every member the sum. */
function voteOrbits(votes: Float32Array, n: number, K: number, root: Int32Array): Float32Array {
  const sum = new Float64Array(n * K);
  for (let i = 0; i < n; i++) for (let c = 0; c < K; c++) sum[root[i] * K + c] += votes[i * K + c];
  const out = new Float32Array(n * K);
  for (let i = 0; i < n; i++) for (let c = 0; c < K; c++) out[i * K + c] = sum[root[i] * K + c];
  return out;
}

/**
 * The clean motif: the labels folded into one repeat (`foldLabels`), tested for mirror
 * symmetry left to right and top to bottom and for a half turn, each about its best centre;
 * each that agrees on at least `REPEAT.symmetry` of the motif is enforced by voting over its
 * orbits (both mirrors imply the half turn).
 */
export function cleanMotif(labels: Uint8Array, W: number, H: number, K: number, lat: RepeatLattice): Motif {
  const { mw, mh, votes } = foldLabels(labels, W, H, K, lat);
  const n = mw * mh;
  const folded = argmax(votes, n, K);
  // Agreement beyond chance (Cohen's kappa): a pattern that is mostly ground agrees with
  // almost any mirror image of itself. Chance is the same for every map (each keeps the
  // colours' shares), so the best centre is the same either way.
  const share = new Float64Array(K);
  for (let i = 0; i < n; i++) share[folded[i]] += 1 / n;
  let chance = 0;
  for (let c = 0; c < K; c++) chance += share[c] * share[c];
  const kappa = (agree: number): number => (chance < 1 ? (agree - chance) / (1 - chance) : 0);
  const mx0 = bestMirror(folded, mw, mh, 0);
  const my0 = bestMirror(folded, mw, mh, 1);
  const mx = { k: mx0.k, agree: kappa(mx0.agree) };
  const my = { k: my0.k, agree: kappa(my0.agree) };
  const okX = mx.agree >= REPEAT.symmetry;
  const okY = my.agree >= REPEAT.symmetry;
  let rot = { kx: mx.k, ky: my.k, agree: 0 };
  if (okX && okY) {
    const map = new Int32Array(n);
    for (let j = 0; j < mh; j++) for (let i = 0; i < mw; i++) map[j * mw + i] = mod(my.k - j - 1, mh) * mw + mod(mx.k - i - 1, mw);
    rot.agree = kappa(agreementOf(folded, map));
  } else {
    rot = bestRotation(folded, mw, mh);
    rot.agree = kappa(rot.agree);
  }
  const okR = okX && okY ? true : !okX && !okY && rot.agree >= REPEAT.symmetry;
  const maps: Int32Array[] = [];
  if (okX) maps.push(mirrorIndex(mw, mh, 0, mx.k));
  if (okY) maps.push(mirrorIndex(mw, mh, 1, my.k));
  if (okR && !(okX && okY)) {
    const map = new Int32Array(n);
    for (let j = 0; j < mh; j++) for (let i = 0; i < mw; i++) map[j * mw + i] = mod(rot.ky - j - 1, mh) * mw + mod(rot.kx - i - 1, mw);
    maps.push(map);
  }
  const clean = maps.length ? voteOrbits(votes, n, K, orbits(n, maps)) : votes;
  return {
    mw,
    mh,
    K,
    votes: clean,
    labels: argmax(clean, n, K),
    centred: lat.kind === 'centred',
    symmetry: { mirrorX: okX, mirrorY: okY, rotate180: okR },
    agreement: { mirrorX: mx.agree, mirrorY: my.agree, rotate180: rot.agree },
    cx: okX ? mx.k / 2 : okR ? rot.kx / 2 : NaN,
    cy: okY ? my.k / 2 : okR ? rot.ky / 2 : NaN,
  };
}

/* ---------- C. On the loom grid ---------- */

/** A repeat found in a picture model, with its clean motif. One per model (see `repeatOf`). */
export interface RepeatModel {
  lattice: RepeatLattice;
  motif: Motif;
  /** The size of the labels it was found in (the cropped source), in pixels. */
  W: number;
  H: number;
}

/** Cells across one repeat at `warps`, and whether `warps` holds whole repeats. */
export function repeatCells(rep: RepeatModel, warps: number): { cells: number; whole: boolean } {
  const W = M.max(1, M.round(warps));
  const ideal = (W * rep.lattice.width) / rep.W;
  const even = rep.lattice.kind === 'centred';
  const k = M.max(1, M.round(W / ideal));
  const snap = W / k;
  if (Number.isInteger(snap) && (!even || snap % 2 === 0) && M.abs(snap - ideal) <= REPEAT.snapCells * ideal) return { cells: snap, whole: true };
  const n = even ? M.max(2, 2 * M.round(ideal / 2)) : M.max(1, M.round(ideal));
  return { cells: n, whole: W % n === 0 };
}

/** Rows down one repeat for a grid `rows` tall (the repeat keeps its share of the picture's height). */
export function repeatRowsFor(rep: RepeatModel, rows: number): number {
  const ideal = (rows * rep.lattice.height) / rep.H;
  return rep.lattice.kind === 'centred' ? M.max(2, 2 * M.round(ideal / 2)) : M.max(1, M.round(ideal));
}

/** A warp count that weaves whole repeats. */
export interface RepeatWarps {
  warps: number;
  /** Repeats across. */
  repeats: number;
  /** Cells across one repeat. */
  cells: number;
}

/**
 * Warp counts between `REPEAT.minWarps` and `REPEAT.maxWarps` that weave whole repeats of at
 * least `REPEAT.minCells` cells, nearest to `current` first: `current` itself when it already
 * does, then counts whose repeats are a multiple of 4 cells (12, 16, 20...: clearly different
 * sizes), as many repeats across as the picture has. At most `REPEAT.suggestions`, plus `current`.
 */
export function repeatWarpSuggestions(rep: RepeatModel, current: number): RepeatWarps[] {
  const out: RepeatWarps[] = [];
  const cur = repeatCells(rep, current);
  if (cur.whole && cur.cells >= REPEAT.minCells && current >= REPEAT.minWarps && current <= REPEAT.maxWarps) {
    out.push({ warps: current, repeats: current / cur.cells, cells: cur.cells });
  }
  const others: RepeatWarps[] = [];
  for (let N = REPEAT.minWarps; N <= REPEAT.maxWarps; N++) {
    if (N === current) continue;
    const { cells, whole } = repeatCells(rep, N);
    if (!whole || cells < REPEAT.minCells || cells % 4 !== 0) continue;
    others.push({ warps: N, repeats: N / cells, cells });
  }
  others.sort((a, b) => M.abs(a.warps - current) - M.abs(b.warps - current) || b.warps - a.warps);
  return out.concat(others.slice(0, REPEAT.suggestions));
}

/** The repeat on the loom grid. */
export interface RepeatGrid {
  /** Cluster per cell, W x H: the tile repeated. */
  cells: Uint8Array;
  W: number;
  H: number;
  /** The tile: one repeat, n x m cells (a centred lattice's tile holds one whole and four quarter motifs). */
  tile: Uint8Array;
  n: number;
  m: number;
  /** Grid cell (x, y) is tile cell ((x + px) mod n, (y + py) mod m). */
  px: number;
  py: number;
  /** Where tile cell (0, 0) starts in the motif, in motif pixels. */
  ox: number;
  oy: number;
  /** 0..1: how well the grid matches the clean motif laid out the same way (`repeatIdeal`). */
  fidelity: number;
}

/** The tile's symmetry maps (cell index to cell index) for a motif rasterised from (ox, oy). */
function tileMaps(motif: Motif, n: number, m: number, ox: number, oy: number): Int32Array[] {
  const cw = motif.mw / n;
  const ch = motif.mh / m;
  const kx = M.round((2 * (motif.cx - ox)) / cw);
  const ky = M.round((2 * (motif.cy - oy)) / ch);
  const make = (f: (i: number, j: number) => number): Int32Array => {
    const map = new Int32Array(n * m);
    for (let j = 0; j < m; j++) for (let i = 0; i < n; i++) map[j * n + i] = f(i, j);
    return map;
  };
  const maps: Int32Array[] = [];
  const s = motif.symmetry;
  if (s.mirrorX) maps.push(make((i, j) => j * n + mod(kx - i - 1, n)));
  if (s.mirrorY) maps.push(make((i, j) => mod(ky - j - 1, m) * n + i));
  if (s.rotate180 && !(s.mirrorX && s.mirrorY)) maps.push(make((i, j) => mod(ky - j - 1, m) * n + mod(kx - i - 1, n)));
  if (motif.centred && n % 2 === 0 && m % 2 === 0) maps.push(make((i, j) => mod(j + m / 2, m) * n + mod(i + n / 2, n)));
  return maps;
}

/** Cells of the tile each motif pixel falls in (by its centre), for a raster from (ox, oy). */
function cellOf(motif: Motif, n: number, m: number, ox: number, oy: number): { ci: Int32Array; cj: Int32Array } {
  const ci = new Int32Array(motif.mw);
  const cj = new Int32Array(motif.mh);
  const cw = motif.mw / n;
  const ch = motif.mh / m;
  for (let i = 0; i < motif.mw; i++) ci[i] = M.min(n - 1, M.floor(mod(i + 0.5 - ox, motif.mw) / cw));
  for (let j = 0; j < motif.mh; j++) cj[j] = M.min(m - 1, M.floor(mod(j + 0.5 - oy, motif.mh) / ch));
  return { ci, cj };
}

/** Majority per cell of a labelled tile over the orbits of `maps` (ties to the lower cluster). */
function symmetrise(tile: Uint8Array, n: number, m: number, K: number, maps: Int32Array[]): Uint8Array {
  if (!maps.length) return tile;
  const votes = new Float32Array(n * m * K);
  for (let i = 0; i < n * m; i++) votes[i * K + tile[i]] = 1;
  return argmax(voteOrbits(votes, n * m, K, orbits(n * m, maps)), n * m, K);
}

/**
 * Removes isolated cells, in place on a tile (wrapping round): a cell with no neighbour of its
 * colour, even diagonally, takes the commonest colour of its four side neighbours. A cell in a
 * diagonal line has a diagonal neighbour of its colour, so lines one cell wide stay whole.
 */
export function tidyTile(tile: Uint8Array, n: number, m: number, K: number): number {
  let changed = 0;
  const next = Uint8Array.from(tile);
  const cnt = new Uint8Array(K);
  for (let j = 0; j < m; j++) {
    for (let i = 0; i < n; i++) {
      const c = tile[j * n + i];
      let alone = true;
      for (let dj = -1; dj <= 1 && alone; dj++) {
        for (let di = -1; di <= 1; di++) {
          if (!di && !dj) continue;
          if (tile[mod(j + dj, m) * n + mod(i + di, n)] === c) {
            alone = false;
            break;
          }
        }
      }
      if (!alone) continue;
      cnt.fill(0);
      cnt[tile[j * n + mod(i - 1, n)]]++;
      cnt[tile[j * n + mod(i + 1, n)]]++;
      cnt[tile[mod(j - 1, m) * n + i]]++;
      cnt[tile[mod(j + 1, m) * n + i]]++;
      let best = c === 0 ? 1 : 0;
      for (let k = 0; k < K; k++) if (k !== c && cnt[k] > cnt[best]) best = k;
      next[j * n + i] = best;
      changed++;
    }
  }
  tile.set(next);
  return changed;
}

/** The tile rasterised from the motif at n x m cells from (ox, oy), with its symmetries and tidied; and how much of the motif it keeps. */
function rasterise(motif: Motif, n: number, m: number, ox: number, oy: number): { tile: Uint8Array; keep: number } {
  const { mw, mh, K, labels } = motif;
  const { ci, cj } = cellOf(motif, n, m, ox, oy);
  const votes = new Float32Array(n * m * K);
  for (let j = 0; j < mh; j++) for (let i = 0; i < mw; i++) votes[(cj[j] * n + ci[i]) * K + labels[j * mw + i]]++;
  let tile = argmax(votes, n * m, K);
  const maps = tileMaps(motif, n, m, ox, oy);
  tile = symmetrise(tile, n, m, K, maps);
  for (let pass = 0; pass < 3; pass++) {
    if (!tidyTile(tile, n, m, K)) break;
    tile = symmetrise(tile, n, m, K, maps);
  }
  let same = 0;
  for (let j = 0; j < mh; j++) for (let i = 0; i < mw; i++) if (tile[cj[j] * n + ci[i]] === labels[j * mw + i]) same++;
  return { tile, keep: same / (mw * mh) };
}

/** Where to start the raster along one axis: the symmetry axis on a cell edge, or on a cell centre. */
function startsFor(centre: number, cell: number, size: number): number[] {
  if (!Number.isFinite(centre)) return [0];
  return [mod(centre, size), mod(centre - cell / 2, size)];
}

/**
 * How symmetric the whole grid is (left to right: `axis` 0): the share of cells that match
 * their mirror image about the grid's middle, or about the middle cell either side of it (an
 * axis through a cell centre: the one cell at the edge without a partner counts as a mismatch).
 */
function gridSymmetry(tile: Uint8Array, n: number, m: number, W: number, H: number, px: number, py: number, axis: 0 | 1): number {
  const size = axis === 0 ? W : H;
  let best = 0;
  // The mirror of x is t - x: t = size - 1 (the middle), size - 2 or size (a middle cell).
  for (const t of [size - 1, size - 2, size]) {
    let same = 0;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const xx = axis === 0 ? t - x : x;
        const yy = axis === 1 ? t - y : y;
        if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
        if (tile[mod(y + py, m) * n + mod(x + px, n)] === tile[mod(yy + py, m) * n + mod(xx + px, n)]) same++;
      }
    }
    best = M.max(best, same / (W * H));
  }
  return best;
}

/**
 * The repeat on a W x H grid: one tile of `repeatCells` x `repeatRowsFor` cells rasterised
 * from the clean motif (majority per cell), with the motif's symmetries enforced cell for
 * cell, isolated cells tidied, and repeated across the grid, so every repeat is the same.
 * The raster starts with the motif's axis on a cell edge or a cell centre, whichever keeps
 * more of it. The grid starts where the whole grid is most symmetric (the pattern centred),
 * then nearest the picture's own top left.
 */
export function repeatGrid(rep: RepeatModel, W: number, H: number): RepeatGrid {
  const { motif } = rep;
  const n = M.max(1, M.min(W, repeatCells(rep, W).cells));
  const m = M.max(1, M.min(H, repeatRowsFor(rep, H)));
  const cw = motif.mw / n;
  const ch = motif.mh / m;
  const sym = motif.symmetry;
  // Phase: the most symmetric start each way, then the one nearest the picture's (0).
  const phase = (tile: Uint8Array, size: number, axis: 0 | 1, on: boolean): { p: number; score: number } => {
    if (!on) return { p: 0, score: 0 };
    let pick = 0;
    let score = -1;
    for (let d = 0; d < size; d++) {
      // Nearest the picture's phase first: 0, 1, size - 1, 2, size - 2...
      const p = d % 2 ? (d + 1) / 2 : mod(-d / 2, size);
      const s = axis === 0 ? gridSymmetry(tile, n, m, W, M.min(H, m), p, 0, 0) : gridSymmetry(tile, n, m, M.min(W, n), H, 0, p, 1);
      if (s > score + 1e-9) {
        score = s;
        pick = p;
      }
    }
    return { p: pick, score };
  };
  // Each way, the axis on a cell edge or a cell centre, whichever keeps more of the motif
  // (and then makes the whole grid more symmetric).
  let best: { tile: Uint8Array; score: number; ox: number; oy: number; px: number; py: number } | null = null;
  for (const oy of startsFor(motif.cy, ch, motif.mh)) {
    for (const ox of startsFor(motif.cx, cw, motif.mw)) {
      const r = rasterise(motif, n, m, ox, oy);
      const fx = phase(r.tile, n, 0, sym.mirrorX);
      const fy = phase(r.tile, m, 1, sym.mirrorY);
      const score = r.keep + 1e-3 * (fx.score + fy.score);
      if (!best || score > best.score + 1e-9) best = { tile: r.tile, score, ox, oy, px: fx.p, py: fy.p };
    }
  }
  const { tile, ox, oy, px, py } = best as { tile: Uint8Array; score: number; ox: number; oy: number; px: number; py: number };
  const cells = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) cells[y * W + x] = tile[mod(y + py, m) * n + mod(x + px, n)];
  const grid: RepeatGrid = { cells, W, H, tile, n, m, px, py, ox, oy, fidelity: 0 };
  grid.fidelity = fidelityToMotif(rep, grid);
  return grid;
}

/** The clean motif laid out the way `grid` lays out its tile, at w x h pixels: the grid's ideal. */
export function repeatIdeal(rep: RepeatModel, grid: RepeatGrid, w: number, h: number): Uint8Array {
  const { motif } = rep;
  const { n, m, px, py, ox, oy, W, H } = grid;
  const cw = motif.mw / n;
  const ch = motif.mh / m;
  const out = new Uint8Array(w * h);
  const us = new Int32Array(w);
  for (let x = 0; x < w; x++) us[x] = M.min(motif.mw - 1, M.floor(mod(ox + mod(((x + 0.5) * W) / w + px, n) * cw, motif.mw)));
  for (let y = 0; y < h; y++) {
    const v = M.min(motif.mh - 1, M.floor(mod(oy + mod(((y + 0.5) * H) / h + py, m) * ch, motif.mh)));
    for (let x = 0; x < w; x++) out[y * w + x] = motif.labels[v * motif.mw + us[x]];
  }
  return out;
}

/** Fidelity (`fidelity`: pixels and edges) of the grid against the clean motif laid out like it, at 240 px on the long side. */
function fidelityToMotif(rep: RepeatModel, grid: RepeatGrid): number {
  const s = ANALYSIS.idealSide / M.max(rep.W, rep.H);
  const w = M.max(1, M.round(rep.W * s));
  const h = M.max(1, M.round(rep.H * s));
  return fidelity({ W: w, H: h, labels: repeatIdeal(rep, grid, w, h) }, grid.cells, grid.W, grid.H).score;
}

/* ---------- The pipeline ---------- */

const repeats = new WeakMap<PictureModel, RepeatModel | null>();

/**
 * The repeat of a fitted picture (weaving mode only; null otherwise, or when the picture does
 * not clearly repeat): `findRepeat` on its source labels, then the clean motif. Cached per model.
 */
export function repeatOf(model: PictureModel): RepeatModel | null {
  const hit = repeats.get(model);
  if (hit !== undefined) return hit;
  let rep: RepeatModel | null = null;
  if (model.prepared.weaving) {
    const { W, H } = model.prepared;
    const labels = sourceLabels(model);
    const lattice = findRepeat(labels, W, H, model.K);
    if (lattice) rep = { lattice, motif: cleanMotif(labels, W, H, model.K, lattice), W, H };
  }
  repeats.set(model, rep);
  return rep;
}

/** What the "How this will weave" card says about a repeat. Numbers only: the words live in the UI. */
export interface RepeatSummary {
  /** Repeats across and down the picture (or crop). */
  across: number;
  down: number;
  kind: RepeatKind;
  symmetry: Symmetries;
  confidence: number;
  /** Cells across and rows down one repeat at the current size. */
  cells: number;
  rows: number;
  /** The current warps weave whole repeats. */
  whole: boolean;
  /** Warp counts that weave whole repeats, nearest the current first (see `repeatWarpSuggestions`). */
  suggestions: RepeatWarps[];
}

export function repeatSummary(rep: RepeatModel, warps: number, rows: number): RepeatSummary {
  const { cells, whole } = repeatCells(rep, warps);
  return {
    across: rep.lattice.across,
    down: rep.lattice.down,
    kind: rep.lattice.kind,
    symmetry: { ...rep.motif.symmetry },
    confidence: rep.lattice.confidence,
    cells,
    rows: repeatRowsFor(rep, rows),
    whole,
    suggestions: repeatWarpSuggestions(rep, warps),
  };
}

/** The two most different yarn colours as shown (`displayColors`), ΔE_OK. */
function displayContrast(model: PictureModel): number {
  const D = displayColors(model);
  let best = 0;
  for (let i = 0; i < model.K; i++) {
    for (let j = i + 1; j < model.K; j++) best = M.max(best, deltaE([D[i * 3], D[i * 3 + 1], D[i * 3 + 2]], [D[j * 3], D[j * 3 + 1], D[j * 3 + 2]]));
  }
  return best;
}

/**
 * How well a repeat weaves at the grid's size. The score is the grid's fidelity to the clean
 * motif laid out the same way (the repeat is the truth, not the photo's noise). It is too
 * detailed when a repeat has fewer than `REPEAT.minCells` cells across, or the score is under
 * `REPEAT.tileFidelity`: then "Try N warps" offers the fewest warps that weave whole repeats of
 * enough cells and score well enough.
 */
export function analyzeRepeat(model: PictureModel, rep: RepeatModel, grid: RepeatGrid, opts: Pick<AnalyzeOptions, 'warps' | 'rows' | 'autoRows' | 'aspect' | 'rowsPerWarp'>): PictureAnalysis {
  const { warps, rows } = opts;
  const aspect = opts.aspect && opts.aspect > 0 ? opts.aspect : rep.W / rep.H;
  const rowsFor = (W: number): number => {
    const h = opts.autoRows ? autoRows(W, aspect, 1, opts.rowsPerWarp ?? 1) : M.round((rows * W) / M.max(1, warps));
    return M.max(LIMITS.rows.min, M.min(LIMITS.rows.max, h));
  };
  const score = grid.fidelity;
  const coarse = grid.n < REPEAT.minCells || score < REPEAT.tileFidelity;
  let level = levelFor(score);
  if (coarse && level === 'good') level = 'rough';
  let recommendedWarps: number | null = coarse ? null : warps;
  if (coarse) {
    for (let N = warps + 1; N <= M.min(LIMITS.warps.max, REPEAT.maxWarps); N++) {
      const { cells, whole } = repeatCells(rep, N);
      if (!whole || cells < REPEAT.minCells) continue;
      if (repeatGrid(rep, N, rowsFor(N)).fidelity >= REPEAT.tileFidelity) {
        recommendedWarps = N;
        break;
      }
    }
  }
  const reasons: AnalysisReason[] = [];
  if (coarse && recommendedWarps !== null) reasons.push({ code: 'too-detailed', warps, recommendedWarps });
  if (level === 'poor' && recommendedWarps === null) reasons.push({ code: 'too-detailed-for-loom', maxWarps: LIMITS.warps.max });
  // Contrast between the yarns as shown (the lit colours): the clustering space flattens light and shade.
  const contrast = displayContrast(model);
  if (contrast < ANALYSIS.lowContrast) reasons.push({ code: 'low-contrast', contrast });
  if (model.prepared.lightingCorrected) reasons.push({ code: 'uneven-light-corrected', range: model.prepared.lightRange });
  if (model.mergedColors > 0) reasons.push({ code: 'colors-merged', merged: model.mergedColors });
  return { level, score, recommendedWarps, reasons, lightingCorrected: model.prepared.lightingCorrected, mergedColors: model.mergedColors };
}
