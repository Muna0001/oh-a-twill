/**
 * Repeating patterns (docs/briefs/picture-v4.md, parts A to C).
 *
 * Draft: lattice finding.
 */
import { resampleArea } from './resample';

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

