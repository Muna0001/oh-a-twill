/**
 * Image helpers for the v2 picture pipeline: area resampling and box blurs on
 * plain Float32Arrays. Pure arithmetic, no platform code.
 */

/** A local alias: looking up the global `Math` in a hot loop is slow in some sandboxes (Jest's VM). */
const M = Math;

type Taps = { start: Int32Array; count: Int32Array; idx: Int32Array; w: Float32Array };

/** For each destination index, the source indices it covers and their weights (summing to 1). */
function areaTaps(src: number, dst: number): Taps {
  const scale = src / dst;
  const start = new Int32Array(dst);
  const count = new Int32Array(dst);
  const idx: number[] = [];
  const w: number[] = [];
  for (let d = 0; d < dst; d++) {
    const a = d * scale;
    const b = (d + 1) * scale;
    start[d] = idx.length;
    if (b - a <= 1) {
      // Upsampling (or 1:1): the source pixel under the centre.
      idx.push(M.min(src - 1, M.floor((a + b) / 2)));
      w.push(1);
    } else {
      const s0 = M.floor(a);
      const s1 = M.min(src, M.ceil(b));
      let sum = 0;
      const from = idx.length;
      for (let s = s0; s < s1; s++) {
        const ov = M.min(b, s + 1) - M.max(a, s);
        if (ov <= 0) continue;
        idx.push(s);
        w.push(ov);
        sum += ov;
      }
      for (let j = from; j < w.length; j++) w[j] /= sum;
    }
    count[d] = idx.length - start[d];
  }
  return { start, count, idx: Int32Array.from(idx), w: Float32Array.from(w) };
}

/**
 * Resizes an image of `ch` interleaved channels from sw x sh to dw x dh.
 * Shrinking averages the covered area (fractional edges weighted); growing
 * repeats the nearest pixel.
 */
export function resampleArea(src: Float32Array, sw: number, sh: number, dw: number, dh: number, ch = 3): Float32Array {
  if (src.length < sw * sh * ch) throw new RangeError(`resampleArea: expected ${sw * sh * ch} values, got ${src.length}`);
  if (sw === dw && sh === dh) return Float32Array.from(src.subarray(0, sw * sh * ch));
  const tx = areaTaps(sw, dw);
  const ty = areaTaps(sh, dh);
  // Horizontal pass: sh rows of dw pixels.
  const mid = new Float32Array(dw * sh * ch);
  for (let y = 0; y < sh; y++) {
    const row = y * sw;
    for (let x = 0; x < dw; x++) {
      const o = (y * dw + x) * ch;
      const s = tx.start[x];
      const e = s + tx.count[x];
      for (let c = 0; c < ch; c++) {
        let acc = 0;
        for (let j = s; j < e; j++) acc += src[(row + tx.idx[j]) * ch + c] * tx.w[j];
        mid[o + c] = acc;
      }
    }
  }
  // Vertical pass.
  const out = new Float32Array(dw * dh * ch);
  for (let y = 0; y < dh; y++) {
    const s = ty.start[y];
    const e = s + ty.count[y];
    for (let x = 0; x < dw; x++) {
      const o = (y * dw + x) * ch;
      for (let c = 0; c < ch; c++) {
        let acc = 0;
        for (let j = s; j < e; j++) acc += mid[(ty.idx[j] * dw + x) * ch + c] * ty.w[j];
        out[o + c] = acc;
      }
    }
  }
  return out;
}

/** One separable box blur of radius r over a single-channel image. Edges average only the pixels that exist. */
function boxOnce(src: Float32Array, W: number, H: number, r: number): Float32Array {
  const tmp = new Float32Array(W * H);
  const out = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    const row = y * W;
    let acc = 0;
    let n = 0;
    for (let x = 0; x <= M.min(r, W - 1); x++) {
      acc += src[row + x];
      n++;
    }
    for (let x = 0; x < W; x++) {
      tmp[row + x] = acc / n;
      const add = x + r + 1;
      const drop = x - r;
      if (add < W) {
        acc += src[row + add];
        n++;
      }
      if (drop >= 0) {
        acc -= src[row + drop];
        n--;
      }
    }
  }
  for (let x = 0; x < W; x++) {
    let acc = 0;
    let n = 0;
    for (let y = 0; y <= M.min(r, H - 1); y++) {
      acc += tmp[y * W + x];
      n++;
    }
    for (let y = 0; y < H; y++) {
      out[y * W + x] = acc / n;
      const add = y + r + 1;
      const drop = y - r;
      if (add < H) {
        acc += tmp[add * W + x];
        n++;
      }
      if (drop >= 0) {
        acc -= tmp[drop * W + x];
        n--;
      }
    }
  }
  return out;
}

/** A box blur of radius r repeated `passes` times (three passes approximate a Gaussian). */
export function boxBlur(src: Float32Array, W: number, H: number, r: number, passes = 3): Float32Array {
  let out = src;
  const rr = M.max(0, M.round(r));
  if (rr === 0) return Float32Array.from(src);
  for (let p = 0; p < passes; p++) out = boxOnce(out, W, H, rr);
  return out;
}

/**
 * Edge-preserving smoothing of an OKLab image (bilateral filter): each pixel
 * becomes a weighted mean of its (2r+1)² neighbourhood, where neighbours count
 * less the further away they are (Gaussian, sigma r / 2) and the more their
 * colour differs (Gaussian in ΔE_OK, sigma `sigmaE`). Thread-by-thread light
 * and shade (small colour steps) is averaged away; the edge of a white dot on
 * tan (a big step) is kept.
 */
export function bilateral(lab: Float32Array, W: number, H: number, r: number, sigmaE: number, guide: Float32Array = lab): Float32Array {
  const out = new Float32Array(W * H * 3);
  const ss = M.max(0.5, r / 2);
  // Weights are rounded to float32 (as they always were) but held as float64, like the
  // pixels below: the arithmetic is unchanged and reading doubles is faster.
  const spatial = new Float64Array((2 * r + 1) * (2 * r + 1));
  for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) spatial[(dy + r) * (2 * r + 1) + dx + r] = M.fround(M.exp(-(dx * dx + dy * dy) / (2 * ss * ss)));
  const inv = 1 / (2 * sigmaE * sigmaE);
  // exp(-d² / 2σ²) tabulated over d² in steps of σ²/64 up to 9σ² (beyond that, weight ~ 0).
  const steps = 64;
  const table = new Float64Array(9 * steps + 1);
  for (let i = 0; i < table.length; i++) table[i] = M.fround(M.exp(-(i / steps) * sigmaE * sigmaE * inv));
  const scale = steps / (sigmaE * sigmaE);
  const tmax = table.length - 1;
  const side = 2 * r + 1;
  const same = guide === lab;
  // Exact float64 copies of the float32 input.
  const src = new Float64Array(lab);
  const gd = same ? src : new Float64Array(guide);
  for (let y = 0; y < H; y++) {
    const y0 = y - r > 0 ? y - r : 0;
    const y1 = y + r < H - 1 ? y + r : H - 1;
    for (let x = 0; x < W; x++) {
      const x0 = x - r > 0 ? x - r : 0;
      const x1 = x + r < W - 1 ? x + r : W - 1;
      const o = (y * W + x) * 3;
      const L = gd[o];
      const A = gd[o + 1];
      const B = gd[o + 2];
      let sw = 0;
      let sL = 0;
      let sA = 0;
      let sB = 0;
      for (let yy = y0; yy <= y1; yy++) {
        const srow = (yy - y + r) * side - x + r;
        let j = (yy * W + x0) * 3;
        for (let xx = x0; xx <= x1; xx++, j += 3) {
          const gL = gd[j];
          const gA = gd[j + 1];
          const gB = gd[j + 2];
          const dL = gL - L;
          const dA = gA - A;
          const dB = gB - B;
          const t = (dL * dL + dA * dA + dB * dB) * scale;
          if (t >= tmax) continue;
          const w = spatial[srow + xx] * table[t | 0];
          sw += w;
          if (same) {
            sL += w * gL;
            sA += w * gA;
            sB += w * gB;
          } else {
            sL += w * src[j];
            sA += w * src[j + 1];
            sB += w * src[j + 2];
          }
        }
      }
      out[o] = sL / sw;
      out[o + 1] = sA / sw;
      out[o + 2] = sB / sw;
    }
  }
  return out;
}

/** Per-channel 3 x 3 median of an image with `ch` interleaved channels (edge pixels repeat outward). */
export function median3(input: Float32Array, W: number, H: number, ch = 3): Float32Array {
  const out = new Float32Array(W * H * ch);
  // An exact float64 copy: reading doubles in the hot loop is faster.
  const src = new Float64Array(input);
  for (let y = 0; y < H; y++) {
    const r0 = (y > 0 ? y - 1 : y) * W;
    const r1 = y * W;
    const r2 = (y < H - 1 ? y + 1 : y) * W;
    for (let x = 0; x < W; x++) {
      const c0 = x > 0 ? x - 1 : x;
      const c2 = x < W - 1 ? x + 1 : x;
      for (let c = 0; c < ch; c++) {
        let p0 = src[(r0 + c0) * ch + c];
        let p1 = src[(r0 + x) * ch + c];
        let p2 = src[(r0 + c2) * ch + c];
        let p3 = src[(r1 + c0) * ch + c];
        let p4 = src[(r1 + x) * ch + c];
        let p5 = src[(r1 + c2) * ch + c];
        let p6 = src[(r2 + c0) * ch + c];
        let p7 = src[(r2 + x) * ch + c];
        let p8 = src[(r2 + c2) * ch + c];
        let t: number;
        // The classic 19-exchange median-of-9 network (Paeth / Devillard).
        if (p1 > p2) { t = p1; p1 = p2; p2 = t; }
        if (p4 > p5) { t = p4; p4 = p5; p5 = t; }
        if (p7 > p8) { t = p7; p7 = p8; p8 = t; }
        if (p0 > p1) { t = p0; p0 = p1; p1 = t; }
        if (p3 > p4) { t = p3; p3 = p4; p4 = t; }
        if (p6 > p7) { t = p6; p6 = p7; p7 = t; }
        if (p1 > p2) { t = p1; p1 = p2; p2 = t; }
        if (p4 > p5) { t = p4; p4 = p5; p5 = t; }
        if (p7 > p8) { t = p7; p7 = p8; p8 = t; }
        if (p0 > p3) { t = p0; p0 = p3; p3 = t; }
        if (p5 > p8) { t = p5; p5 = p8; p8 = t; }
        if (p4 > p7) { t = p4; p4 = p7; p7 = t; }
        if (p3 > p6) { t = p3; p3 = p6; p6 = t; }
        if (p1 > p4) { t = p1; p1 = p4; p4 = t; }
        if (p2 > p5) { t = p2; p2 = p5; p5 = t; }
        if (p4 > p7) { t = p4; p4 = p7; p7 = t; }
        if (p4 > p2) { t = p4; p4 = p2; p2 = t; }
        if (p6 > p4) { t = p6; p6 = p4; p4 = t; }
        if (p4 > p2) { t = p4; p4 = p2; p2 = t; }
        out[(r1 + x) * ch + c] = p4;
      }
    }
  }
  return out;
}

/** Median of `n` values in `buf` (reordered in place). */
function medianOf(buf: Float64Array, n: number): number {
  // Insertion sort: windows are a few dozen values at most.
  for (let i = 1; i < n; i++) {
    const v = buf[i];
    let j = i - 1;
    while (j >= 0 && buf[j] > v) {
      buf[j + 1] = buf[j];
      j--;
    }
    buf[j + 1] = v;
  }
  return n & 1 ? buf[n >> 1] : 0.5 * (buf[(n >> 1) - 1] + buf[n >> 1]);
}

/**
 * Separable median of an image with `ch` interleaved channels: a running median over
 * `2 rx + 1` pixels across, then over `2 ry + 1` down (per channel; windows shrink at the
 * edges). A cheap stand-in for a full rx x ry median that flattens texture at that scale
 * while keeping edges between larger areas.
 */
export function medianSeparable(input: Float32Array, W: number, H: number, rx: number, ry: number, ch = 3): Float32Array {
  const pass = (src: Float32Array, horizontal: boolean, r: number): Float32Array => {
    const out = new Float32Array(src.length);
    const buf = new Float64Array(2 * r + 1);
    const len = horizontal ? W : H;
    const lines = horizontal ? H : W;
    for (let line = 0; line < lines; line++) {
      for (let i = 0; i < len; i++) {
        const a = M.max(0, i - r);
        const b = M.min(len - 1, i + r);
        for (let c = 0; c < ch; c++) {
          let n = 0;
          for (let k = a; k <= b; k++) buf[n++] = src[((horizontal ? line * W + k : k * W + line) * ch) + c];
          out[((horizontal ? line * W + i : i * W + line) * ch) + c] = medianOf(buf, n);
        }
      }
    }
    return out;
  };
  const rrx = M.max(0, M.round(rx));
  const rry = M.max(0, M.round(ry));
  let out = rrx > 0 ? pass(input, true, rrx) : Float32Array.from(input);
  if (rry > 0) out = pass(out, false, rry);
  return out;
}
