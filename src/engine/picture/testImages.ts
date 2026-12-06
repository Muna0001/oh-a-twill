/**
 * Synthetic pictures for the v2 pipeline tests (docs/briefs/picture-v2.md, part F).
 * Generated, never committed as files. Test-only: not exported from the index.
 * Every image is r, g, b triples, 0..255.
 */
import type { CropRect } from './v2';
import { resampleArea } from './resample';
import { sourceSize } from './v2';

/** A local alias: looking up the global `Math` in a hot loop is slow in some sandboxes (Jest's VM). */
const M = Math;

export interface TestImage {
  W: number;
  H: number;
  px: Float32Array;
}

function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (M.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

const clamp255 = (v: number) => M.max(0, M.min(255, v));

/** The owner's photo, imitated: tan plain weave, light from the top left, a border and a dot motif. */
export const WOVEN = {
  tan: [190, 140, 96],
  white: [238, 240, 236],
  blue: [128, 176, 214],
  /** Where the motif sits, as fractions of the picture (a crop to it). */
  motif: { x: 0.18, y: 0.32, w: 0.66, h: 0.5 } as CropRect,
} as const;

/**
 * A photo of a woven piece, W x H (default 960 x 1280, portrait like a phone photo):
 * - plain-weave texture: threads 8 px apart, each with its own light and shade,
 *   dark gaps between them;
 * - light falling off from the top left (about 1.15x to 0.8x);
 * - a border of white dots near the top;
 * - a motif of white dots on a lattice (a diamond outline and a cross) with
 *   clusters of pale-blue dots, each dot about 1.5 threads across.
 */
export function wovenPhoto(W = 960, H = 1280): TestImage {
  const px = new Float32Array(W * H * 3);
  const rnd = lcg(20261205);
  const unit = W / 120; // 8 px at 960 wide
  const threadShade = new Float32Array(4096).map(() => 0.85 + rnd() * 0.3);
  // Dots: centre (in units), colour.
  const dots: { x: number; y: number; c: readonly number[] }[] = [];
  const mx = WOVEN.motif;
  const cols = 120;
  const rows = M.round((120 * H) / W);
  // Border: a row of white dots at 8 % of the height.
  for (let x = 2; x < cols - 2; x += 2.5) dots.push({ x, y: rows * 0.08, c: WOVEN.white });
  // Motif lattice inside the motif box.
  const cx = (mx.x + mx.w / 2) * cols;
  const cy = (mx.y + mx.h / 2) * rows;
  const R = (M.min(mx.w * cols, mx.h * rows) / 2) * 0.9;
  for (let gy = -R; gy <= R; gy += 3) {
    for (let gx = -R; gx <= R; gx += 3) {
      const d = M.abs(gx) + M.abs(gy);
      const onDiamond = M.abs(d - R * 0.85) < 2.2;
      const onCross = (M.abs(gx) < 1 || M.abs(gy) < 1) && d < R * 0.6;
      if (onDiamond || onCross) dots.push({ x: cx + gx, y: cy + gy, c: WOVEN.white });
    }
  }
  // Four pale-blue clusters (5 dots in a plus shape) between the arms.
  for (const [ox, oy] of [
    [-0.45, -0.45],
    [0.45, -0.45],
    [-0.45, 0.45],
    [0.45, 0.45],
  ]) {
    for (const [dx, dy] of [
      [0, 0],
      [2.2, 0],
      [-2.2, 0],
      [0, 2.2],
      [0, -2.2],
    ]) {
      dots.push({ x: cx + ox * R + dx, y: cy + oy * R + dy, c: WOVEN.blue });
    }
  }
  const dotR = 1.1; // units
  // Spatial index: dots by unit cell.
  const index = new Map<number, number[]>();
  dots.forEach((d, i) => {
    for (let yy = M.floor(d.y - dotR) - 1; yy <= M.floor(d.y + dotR) + 1; yy++) {
      for (let xx = M.floor(d.x - dotR) - 1; xx <= M.floor(d.x + dotR) + 1; xx++) {
        const k = yy * 1000 + xx;
        const list = index.get(k);
        if (list) list.push(i);
        else index.set(k, [i]);
      }
    }
  });

  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const u = x / unit;
      const v = y / unit;
      // Plain weave: alternate warp-up and weft-up squares; shade across each thread.
      const tx = M.floor(u);
      const ty = M.floor(v);
      const fx = u - tx;
      const fy = v - ty;
      const warpUp = (tx + ty) % 2 === 0;
      const across = warpUp ? fx : fy;
      let shade = 0.78 + 0.32 * M.sin(M.PI * across) * threadShade[(tx * 31 + ty * 17) & 4095];
      const gap = M.min(fx, 1 - fx, fy, 1 - fy);
      if (gap < 0.08) shade *= 0.6;
      let c: readonly number[] = WOVEN.tan;
      // Raised dots: brighter in the middle, darker at the rim.
      for (const i of index.get(M.floor(v) * 1000 + M.floor(u)) ?? []) {
        const d = dots[i];
        const r = M.hypot(u - d.x, v - d.y) / dotR;
        if (r < 1) {
          c = d.c;
          shade = 1.02 - 0.3 * r * r - 0.08 * (v - d.y);
          break;
        }
      }
      // Light from the top left.
      const light = 1.15 - 0.35 * (0.5 * (x / W) + 0.5 * (y / H));
      const noise = (rnd() - 0.5) * 10;
      const o = (y * W + x) * 3;
      for (let ch = 0; ch < 3; ch++) px[o + ch] = clamp255(c[ch] * shade * light + noise);
    }
  }
  return { W, H, px };
}

/** Colours of the synthetic weaving (picture-v3 tests): yarns like the owner's second photo. */
export const WEFT = {
  orange: [205, 118, 80],
  green: [98, 140, 76],
  cream: [234, 222, 200],
  /** The warp, showing between bumps. */
  warp: [92, 104, 60],
  background: [120, 96, 80],
  fringe: [176, 136, 100],
} as const;

export interface WovenTextureOptions {
  /** Picture size. */
  W?: number;
  H?: number;
  /** The woven panel, as fractions of the picture (the rest is background and fringe). */
  panel?: CropRect;
  /** Warps across the panel. */
  warps?: number;
  /** Rows in the width of one warp. */
  rowsPerWarp?: number;
  /** A fringe of strands below the panel. */
  fringe?: boolean;
}

/**
 * A photo of a weft-faced weaving, imitated (picture-v3 tests):
 * - plain weave packed down: in each row the weft makes a bump (an oval one warp wide)
 *   over every other warp, and the next row's bumps sit over the warps between (a brick
 *   pattern); each bump is lit on top and shaded below and towards its rim, with shadow
 *   between bumps (the warp shows there in the top band only: weft-faced weaving covers
 *   the warp);
 * - an orange field with a green block in the middle and a cream band near the top (two rows: a pass and its return);
 * - light falling off from the top left (about 1.15x to 0.85x);
 * - outside the panel, a plain background (mottled), and optionally a fringe of
 *   strands hanging straight down below it.
 */
export function wovenTexture(opts: WovenTextureOptions = {}): TestImage {
  const W = opts.W ?? 600;
  const H = opts.H ?? 800;
  const panel = opts.panel ?? { x: 0, y: 0, w: 1, h: 1 };
  const warps = opts.warps ?? 24;
  const rpw = opts.rowsPerWarp ?? 1.5;
  const px = new Float32Array(W * H * 3);
  const rnd = lcg(20261206);
  const x0 = panel.x * W;
  const y0 = panel.y * H;
  const pw = panel.w * W;
  const ph = panel.h * H;
  const p = pw / warps;
  const q = p / rpw;
  const rows = M.floor(ph / q);
  const jitter = new Float32Array(4096).map(() => 0.9 + rnd() * 0.2);
  const colourAt = (u: number, v: number): readonly number[] => {
    // u, v: 0..1 inside the panel.
    if (v > 0.06 && v < 0.06 + 2.2 / rows) return WEFT.cream;
    if (u > 0.3 && u < 0.7 && v > 0.3 && v < 0.85) return WEFT.green;
    return WEFT.orange;
  };
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const light = 1.15 - 0.3 * (0.5 * (x / W) + 0.5 * (y / H));
      const noise = (rnd() - 0.5) * 8;
      const o = (y * W + x) * 3;
      let c: readonly number[];
      let shade: number;
      const inPanel = x >= x0 && x < x0 + pw && y >= y0 && y < y0 + ph;
      if (inPanel) {
        // Bumps are ovals one warp wide and about 1.6 rows tall, over every other warp, the
        // next row's over the warps between: each oval nestles into the row below.
        const ry = (y - y0) / q;
        const ux = (x - x0) / p;
        let best = Infinity;
        let bu = 0;
        let bv = 0;
        let fy = 0;
        let id = 0;
        for (let r = M.floor(ry) - 1; r <= M.floor(ry) + 1; r++) {
          const shift = ((r % 2) + 2) % 2;
          const k = M.round((ux - shift - 0.5) / 2);
          for (let kk = k - 1; kk <= k + 1; kk++) {
            const cx = kk * 2 + shift + 0.5;
            const dx = (ux - cx) / 0.62;
            const dy = (ry - (r + 0.5)) / 0.85;
            const d = dx * dx + dy * dy;
            if (d < best) {
              best = d;
              bu = cx / warps;
              bv = (r + 0.5) / rows;
              fy = dy;
              id = r * 131 + kk * 7;
            }
          }
        }
        if (best <= 1) {
          c = colourAt(M.min(1, M.max(0, bu)), M.min(1, M.max(0, bv)));
          // Lit on top, shaded below and towards the rim.
          shade = (0.95 - 0.3 * fy - 0.25 * best) * jitter[id & 4095];
        } else {
          // Between ovals: shadow, and the warp showing in the top band.
          c = bv < 0.2 ? WEFT.warp : colourAt(M.min(1, M.max(0, bu)), M.min(1, M.max(0, bv)));
          shade = bv < 0.2 ? 0.85 : 0.5;
        }
      } else if (opts.fringe && y >= y0 + ph && x >= x0 && x < x0 + pw) {
        // Strands straight down, about a warp apart, with their own twist shading.
        const sx = (x - x0) / p;
        const f = sx - M.floor(sx);
        c = f < 0.75 ? WEFT.fringe : WEFT.background;
        shade = f < 0.75 ? 0.75 + 0.3 * M.sin(M.PI * (f / 0.75)) : 0.7;
      } else {
        c = WEFT.background;
        shade = 0.9 + 0.1 * M.sin(x / 37) * M.cos(y / 53);
      }
      for (let ch = 0; ch < 3; ch++) px[o + ch] = clamp255(c[ch] * shade * light + noise);
    }
  }
  return { W, H, px };
}

/** Two flat shapes in colours very close together (ΔE_OK about 0.08): a disc on a field. */
export function lowContrast(W = 480, H = 480): TestImage {
  const px = new Float32Array(W * H * 3);
  const a = [176, 164, 150];
  const b = [196, 184, 170];
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const inside = M.hypot(x - W / 2, y - H / 2) < W * 0.3;
      px.set(inside ? b : a, (y * W + x) * 3);
    }
  }
  return { W, H, px };
}

/**
 * A black and white checkerboard of `size` px squares. 3 px: finer than any frame loom
 * can weave, but still visible in the source (a 480 px picture is sampled at 447 px, so
 * 2 px squares would already blur into grey before the analysis sees them).
 */
export function checkerboard(W = 480, H = 480, size = 3): TestImage {
  const px = new Float32Array(W * H * 3);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const v = (M.floor(x / size) + M.floor(y / size)) % 2 ? 250 : 20;
      px.fill(v, (y * W + x) * 3, (y * W + x) * 3 + 3);
    }
  }
  return { W, H, px };
}

/**
 * What the media layer hands the engine: the picture, cropped, resampled to
 * `sourceSize` (the canvas does this on the web, the image manipulator on phones).
 */
export function toSource(img: TestImage, crop: CropRect | null = null): TestImage {
  const c = crop ?? { x: 0, y: 0, w: 1, h: 1 };
  const x0 = M.round(c.x * img.W);
  const y0 = M.round(c.y * img.H);
  const cw = M.max(1, M.round(c.w * img.W));
  const ch = M.max(1, M.round(c.h * img.H));
  const cut = new Float32Array(cw * ch * 3);
  for (let y = 0; y < ch; y++) cut.set(img.px.subarray(((y0 + y) * img.W + x0) * 3, ((y0 + y) * img.W + x0 + cw) * 3), y * cw * 3);
  const { W, H } = sourceSize(cw, ch);
  return { W, H, px: resampleArea(cut, cw, ch, W, H) };
}

/** Colours of the synthetic patterned cloth (picture-v4 tests): pink floats on a gold ground. */
export const FLOATS = {
  ground: [176, 132, 52],
  float: [226, 76, 92],
} as const;

export interface FloatLatticeOptions {
  W?: number;
  H?: number;
  /** The repeat's size in pixels: whole floats across and an even number of float rows down (as on a loom), halves of those when centred. */
  P?: number;
  Q?: number;
  /** Centred: diamonds, every other row of repeats offset by half (the owner's cloth). Rectangular: a grid of repeats. */
  kind?: 'centred' | 'rectangular';
  /** Where the lattice starts, in pixels. */
  origin?: [number, number];
  /** Largest random shift of each repeat, in pixels. */
  jitter?: number;
  /** Float size in pixels (across, down). */
  float?: [number, number];
  seed?: number;
}

/**
 * Whether the motif is a float at (u, v), each 0..1 across one repeat (picture-v4 tests).
 * Centred: a lattice of diamond outlines (the lines through the middles of the repeat's
 * sides) with a small solid diamond in the middle of each diamond (the repeat's centre and
 * its corners). Rectangular: a solid diamond in each repeat, with a band between the rows of them.
 */
export function floatMotif(u: number, v: number, kind: 'centred' | 'rectangular'): boolean {
  const d = M.abs(u - 0.5) + M.abs(v - 0.5);
  if (kind === 'centred') return M.abs(d - 0.5) < 0.07 || d < 0.13 || d > 0.87;
  return d < 0.24 || v < 0.15;
}

/**
 * The generator's motif as woven, at a picture position (no jitter): pink when the float
 * there is pink. This is the tile `floatLattice` draws (picture-v4 tests).
 */
export function floatAt(x: number, y: number, opts: FloatLatticeOptions = {}): boolean {
  const P = opts.P ?? 224;
  const Q = opts.Q ?? 252;
  const [ox, oy] = opts.origin ?? [0, 0];
  const [fw, fh] = opts.float ?? [16, 9];
  const row = M.floor(y / fh);
  const off = row % 2 ? fw / 2 : 0;
  const fcx = M.floor((x - off) / fw) * fw + off + fw / 2;
  const fcy = row * fh + fh / 2;
  return floatMotif(((((fcx - ox) / P) % 1) + 1) % 1, ((((fcy - oy) / Q) % 1) + 1) % 1, opts.kind ?? 'centred');
}

/**
 * A close-up photo of patterned cloth, imitated (picture-v4 tests): a gold ground of fine
 * ribs (thread texture), with pink weft floats (ovals lit on top, in a brick pattern) where
 * the motif is pink; light falling off from the top left; noise; and each repeat shifted by
 * a small random amount, as in a hand-woven piece.
 */
export function floatLattice(opts: FloatLatticeOptions = {}): TestImage {
  const W = opts.W ?? 480;
  const H = opts.H ?? 456;
  const P = opts.P ?? 224;
  const Q = opts.Q ?? 252;
  const kind = opts.kind ?? 'centred';
  const [ox, oy] = opts.origin ?? [0, 0];
  const jitter = opts.jitter ?? 3;
  const [fw, fh] = opts.float ?? [16, 9];
  const rnd = lcg(opts.seed ?? 20261207);
  const px = new Float32Array(W * H * 3);
  const shift = new Float32Array(64 * 64 * 2).map(() => (rnd() * 2 - 1) * jitter);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      // Which repeat, and its jitter.
      const rx = M.floor((x - ox) / P);
      const ry = M.floor((y - oy) / Q);
      const s = ((((ry & 63) * 64 + (rx & 63)) * 2) | 0) & (64 * 64 * 2 - 1);
      const jx = x - shift[s];
      const jy = y - shift[s + 1];
      // The float this pixel is in: rows of floats fh tall, every other row offset by half.
      const row = M.floor(jy / fh);
      const off = row % 2 ? fw / 2 : 0;
      const col = M.floor((jx - off) / fw);
      const fcx = col * fw + off + fw / 2;
      const fcy = row * fh + fh / 2;
      const u = ((((fcx - ox) / P) % 1) + 1) % 1;
      const v = ((((fcy - oy) / Q) % 1) + 1) % 1;
      const dx = (jx - fcx) / (fw * 0.56);
      const dy = (jy - fcy) / (fh * 0.56);
      const inFloat = dx * dx + dy * dy <= 1 && floatMotif(u, v, kind);
      let c: readonly number[];
      let shade: number;
      if (inFloat) {
        c = FLOATS.float;
        shade = 1.02 - 0.22 * dy - 0.18 * (dx * dx + dy * dy);
      } else {
        c = FLOATS.ground;
        // Fine ribs: a thread every 4 px down, lit on top.
        shade = 0.82 + 0.16 * M.sin((2 * M.PI * y) / 4);
      }
      const light = 1.12 - 0.28 * (0.5 * (x / W) + 0.5 * (y / H));
      const noise = (rnd() - 0.5) * 14;
      const o = (y * W + x) * 3;
      for (let ch = 0; ch < 3; ch++) px[o + ch] = clamp255(c[ch] * shade * light + noise);
    }
  }
  return { W, H, px };
}
