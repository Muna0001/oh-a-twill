/**
 * How well a picture will weave (docs/briefs/picture-v2.md, part B).
 *
 * Fidelity compares the woven grid with an "ideal": the same source quantized
 * with the same palette at 240 px on the long side. The grid is scaled up to
 * that size (nearest neighbour) and scored on pixel agreement (70 %) and edge
 * agreement (30 %: the share of ideal edges within 1 px of a grid edge).
 */
import { LIMITS } from '../types';
import { autoRows } from './sample';
import { sourceLabels, voteGrid, type PictureModel } from './v2';

/** A local alias: looking up the global `Math` in a hot loop is slow in some sandboxes (Jest's VM). */
const M = Math;

export type AnalysisLevel = 'good' | 'rough' | 'poor';

/** Why a picture weaves the way it does. Numbers only: the words live in the UI. */
export type AnalysisReason =
  | { code: 'too-detailed'; warps: number; recommendedWarps: number }
  | { code: 'too-detailed-for-loom'; maxWarps: number }
  | { code: 'low-contrast'; contrast: number }
  | { code: 'textured-photo'; texture: number; contrast: number }
  | { code: 'uneven-light-corrected'; range: number }
  | { code: 'colors-merged'; merged: number };

export type AnalysisReasonCode = AnalysisReason['code'];

export interface PictureAnalysis {
  level: AnalysisLevel;
  /** 0..1 fidelity at the current warps. */
  score: number;
  /** The fewest warps (current up to 120, in steps of 4) that reach `ANALYSIS.target`; null if none does. */
  recommendedWarps: number | null;
  reasons: AnalysisReason[];
  lightingCorrected: boolean;
  mergedColors: number;
}

/** Thresholds, tuned on the test images (see picture-v2 tests). */
export const ANALYSIS = {
  /** Long side of the ideal. */
  idealSide: 240,
  pixelWeight: 0.7,
  edgeWeight: 0.3,
  /** Level thresholds: good at or above `good`, rough at or above `rough`, else poor. */
  good: 0.75,
  rough: 0.7,
  /**
   * The score the warp recommendation looks for. Higher than `good` on purpose: a bold
   * flower is already "good" at 0.75, but a detailed photo needs 0.78 before its motif reads.
   */
  target: 0.78,
  /** Warp step for the recommendation search. */
  warpStep: 4,
  /** At most this many trial grids per analysis. */
  maxTrials: 30,
  /** Low contrast: the two most different palette colours are closer than this (ΔE_OK). */
  lowContrast: 0.12,
  /** Textured photo: fine-scale lightness noise in the background, relative to the palette contrast. */
  texture: 0.1,
} as const;

/** The ideal: the source at 240 px on the long side, quantized with the same palette (cached). */
export function idealLabels(model: PictureModel): { W: number; H: number; labels: Uint8Array } {
  if (model.ideal) return model.ideal;
  const { W: sw, H: sh } = model.prepared;
  const s = ANALYSIS.idealSide / M.max(sw, sh);
  const W = M.max(1, M.round(sw * s));
  const H = M.max(1, M.round(sh * s));
  model.ideal = { W, H, labels: voteGrid(model, W, H, false) };
  return model.ideal;
}

/** Fidelity of a grid of cluster indices (gw x gh) against the ideal. */
export function fidelity(ideal: { W: number; H: number; labels: Uint8Array }, cells: Uint8Array, gw: number, gh: number): { score: number; pixel: number; edge: number } {
  const { W, H, labels } = ideal;
  const up = new Uint8Array(W * H);
  const gx = new Int32Array(W);
  for (let x = 0; x < W; x++) gx[x] = M.min(gw - 1, M.floor((x * gw) / W));
  for (let y = 0; y < H; y++) {
    const row = M.min(gh - 1, M.floor((y * gh) / H)) * gw;
    for (let x = 0; x < W; x++) up[y * W + x] = cells[row + gx[x]];
  }
  let same = 0;
  for (let i = 0; i < W * H; i++) if (up[i] === labels[i]) same++;
  // Edges: a pixel whose right or lower neighbour differs.
  const edgesOf = (m: Uint8Array): Uint8Array => {
    const e = new Uint8Array(W * H);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = y * W + x;
        if ((x + 1 < W && m[i] !== m[i + 1]) || (y + 1 < H && m[i] !== m[i + W])) e[i] = 1;
      }
    }
    return e;
  };
  const ei = edgesOf(labels);
  const eg = edgesOf(up);
  let total = 0;
  let hit = 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (!ei[y * W + x]) continue;
      total++;
      let near = false;
      for (let dy = -1; dy <= 1 && !near; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= H) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx >= 0 && xx < W && eg[yy * W + xx]) {
            near = true;
            break;
          }
        }
      }
      if (near) hit++;
    }
  }
  const pixel = same / (W * H);
  const edge = total === 0 ? 1 : hit / total;
  return { score: ANALYSIS.pixelWeight * pixel + ANALYSIS.edgeWeight * edge, pixel, edge };
}

/** Fidelity of the grid at W x H (cached on the model). */
export function scoreAt(model: PictureModel, W: number, H: number, tidy: boolean): number {
  const key = `${W}x${H}|${tidy ? 1 : 0}`;
  const hit = model.scores.get(key);
  if (hit !== undefined) return hit;
  const s = fidelity(idealLabels(model), voteGrid(model, W, H, tidy), W, H).score;
  model.scores.set(key, s);
  return s;
}

export function levelFor(score: number): AnalysisLevel {
  return score >= ANALYSIS.good ? 'good' : score >= ANALYSIS.rough ? 'rough' : 'poor';
}

/** The two most different palette colours, ΔE_OK. */
export function paletteContrast(model: PictureModel): number {
  const C = model.centroids;
  // Weaving mode clusters on scaled lightness; contrast is in true OKLab.
  const lw = model.prepared.lWeight ?? 1;
  let best = 0;
  for (let i = 0; i < model.K; i++) {
    for (let j = i + 1; j < model.K; j++) {
      const a = (C[i * 3] - C[j * 3]) / lw;
      const b = C[i * 3 + 1] - C[j * 3 + 1];
      const c = C[i * 3 + 2] - C[j * 3 + 2];
      best = M.max(best, M.sqrt(a * a + b * b + c * c));
    }
  }
  return best;
}

/**
 * Fine-scale lightness noise in the background: the RMS difference between the
 * lightness before and after smoothing, over background pixels away from any
 * edge. Thread-by-thread light and shade in a photo of cloth shows up here;
 * flat artwork gives about 0.
 */
export function backgroundTexture(model: PictureModel): number {
  const { W, H, lab, rawL, flat } = model.prepared;
  const L = sourceLabels(model);
  const d = model.dominant;
  let sum = 0;
  let n = 0;
  for (let i = 0; i < W * H; i++) {
    if (L[i] !== d || !flat[i]) continue;
    const diff = rawL[i] - lab[i * 3];
    sum += diff * diff;
    n++;
  }
  return n === 0 ? 0 : M.sqrt(sum / n);
}

export interface AnalyzeOptions {
  /** Current warps (grid width). */
  warps: number;
  /** Current grid height. */
  rows: number;
  /** True when rows follow the picture's shape; trials then use auto rows too. */
  autoRows: boolean;
  tidy: boolean;
  /** The picture's (crop's) width / height; defaults to the source's. */
  aspect?: number;
  /** Rows in the width of one warp, for auto rows in the warp search. Default 1. */
  rowsPerWarp?: number;
  /** The grid actually built at warps x rows, in cluster indices; computed when missing. */
  cells?: Uint8Array;
}

/** Scores the current grid, searches for a better warp count, and lists the reasons. */
export function analyzePicture(model: PictureModel, opts: AnalyzeOptions): PictureAnalysis {
  const { warps, rows, tidy } = opts;
  const aspect = opts.aspect && opts.aspect > 0 ? opts.aspect : model.prepared.W / model.prepared.H;
  const rowsFor = (W: number): number => {
    const h = opts.autoRows ? autoRows(W, aspect, 1, opts.rowsPerWarp ?? 1) : M.round((rows * W) / M.max(1, warps));
    return M.max(LIMITS.rows.min, M.min(LIMITS.rows.max, h));
  };
  const score = opts.cells ? fidelity(idealLabels(model), opts.cells, warps, rows).score : scoreAt(model, warps, rows, tidy);
  const level = levelFor(score);

  let recommendedWarps: number | null = null;
  if (score >= ANALYSIS.target) recommendedWarps = warps;
  else {
    let trials = 0;
    for (let W = warps + ANALYSIS.warpStep; W <= LIMITS.warps.max && trials < ANALYSIS.maxTrials; W += ANALYSIS.warpStep, trials++) {
      if (scoreAt(model, W, rowsFor(W), tidy) >= ANALYSIS.target) {
        recommendedWarps = W;
        break;
      }
    }
  }

  // "Use {N} warps" is only offered when the picture is not already good here.
  const reasons: AnalysisReason[] = [];
  if (level !== 'good' && recommendedWarps !== null && recommendedWarps > warps) {
    reasons.push({ code: 'too-detailed', warps, recommendedWarps });
  }
  if (level === 'poor' && recommendedWarps === null) reasons.push({ code: 'too-detailed-for-loom', maxWarps: LIMITS.warps.max });
  const contrast = paletteContrast(model);
  if (contrast < ANALYSIS.lowContrast) reasons.push({ code: 'low-contrast', contrast });
  const texture = model.prepared.weaving ? 0 : backgroundTexture(model);
  // A photo of a weaving is meant to be textured: its texture was read, not scored (picture-v3, part B).
  if (!model.prepared.weaving && contrast > 0 && texture / contrast > ANALYSIS.texture) reasons.push({ code: 'textured-photo', texture, contrast });
  if (model.prepared.lightingCorrected) reasons.push({ code: 'uneven-light-corrected', range: model.prepared.lightRange });
  if (model.mergedColors > 0) reasons.push({ code: 'colors-merged', merged: model.mergedColors });

  return { level, score, recommendedWarps, reasons, lightingCorrected: model.prepared.lightingCorrected, mergedColors: model.mergedColors };
}
