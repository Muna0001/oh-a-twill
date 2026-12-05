/** Store contracts. Frozen after WP0. See PLAN.md section 5. */
import type { PatternSetup, PicWeave, Side } from '@/engine/types';

/** Where a project is in its weave: start twining, the pattern rows, finish twining, done. */
export type TwiningPhase = 'start' | 'weave' | 'end' | 'done';

/**
 * Two rows of twining before row 1 and after the last row, to lock the edges.
 * `row` is the twining row within `start` or `end`; it is ignored in `weave` and `done`.
 */
export interface Twining {
  enabled: boolean;
  phase: TwiningPhase;
  row: 1 | 2;
}

interface ProjectBase {
  id: string;
  name: string;
  warps: number;
  createdAt: number;
  updatedAt: number;
  /** Current row, 1-based. For pictures, H + 1 means finished. */
  row: number;
  /** Start and finish twining, and the phase the project is in. */
  twining: Twining;
}

export interface PatternProject extends ProjectBase {
  kind: 'pattern';
  stitchId: string;
  setup: PatternSetup;
  colors: [string, string];
}

export interface PictureProject extends ProjectBase {
  kind: 'picture';
  imageUri: string | null;
  imageW: number;
  imageH: number;
  /** 0 = auto from the picture's shape. */
  rows: number;
  k: number;
  tidy: boolean;
  weave: PicWeave;
}

export type Project = PatternProject | PictureProject;

export interface Settings {
  defaultWarps: number;
  defaultSide: Side;
  defaultColors: [string, string];
  haptics: boolean;
  keepAwake: boolean;
  theme: 'system' | 'light' | 'dark';
  favourites: string[];
}
