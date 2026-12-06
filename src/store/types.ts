/** Store contracts. Frozen after WP0. See PLAN.md section 5. */
import type { CropRect } from '@/engine/picture';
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
  /**
   * Picture matching: 1 = the reference app's (kept for projects saved before v2, so a
   * grid never changes mid-weave), 2 = v2 (docs/briefs/picture-v2.md). Contract change
   * authorised by the picture-v2 brief, part D.
   */
  algo: 1 | 2;
  /** The part of the picture to weave, as fractions of its width and height; null = all of it. */
  crop: CropRect | null;
  /** The person chose to weave a picture rated "poor" anyway (shows the row guide). Reset by a new picture. */
  weaveAnyway: boolean;
  /**
   * Rows that fit in the width of one warp (1, 1.5 or 2): weft-faced weaving packs more rows.
   * Auto rows = warps x (crop height / crop width) x rowsPerWarp. Contract change authorised
   * by the picture-v3 brief, part A.
   */
  rowsPerWarp: number;
  /**
   * What the picture is: any picture, or a photo of a weaving (yarn colours read through the
   * thread texture). Contract change authorised by the picture-v3 brief, part B.
   */
  source: PictureSource;
  /**
   * Weaving mode: when the photo shows a repeating pattern, weave every repeat the same
   * ('auto', the default for new projects) or read each cell on its own as before ('off').
   * Contract change authorised by the picture-v4 brief, part D.
   */
  repeat: PictureRepeat;
}

/** See `PictureProject.source`. */
export type PictureSource = 'picture' | 'weaving';

/** See `PictureProject.repeat`. */
export type PictureRepeat = 'auto' | 'off';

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
