import type { CropRect, PictureAnalysis, RepeatSummary, ThreadEstimate, WeavingCrop } from '@/engine/picture';
import type { PictureGrid } from '@/engine/types';

export type PickSource = 'library' | 'camera';

/**
 * A picture that has been imported and stored on this device.
 * `uri` is opaque: pass it back to this module (`thumbnailSource` turns it
 * into something `<Image>` can show). `width`/`height` are the stored size.
 */
export interface PickedPicture {
  uri: string;
  width: number;
  height: number;
}

/** The fields of a PictureProject that decide the grid. */
export interface BuildPictureParams {
  imageUri: string;
  imageW: number;
  imageH: number;
  warps: number;
  /** 0 = match the picture's shape. */
  rows: number;
  k: number;
  tidy: boolean;
  /** Picture matching: 1 (the reference's, the default) or 2 (docs/briefs/picture-v2.md). */
  algo?: 1 | 2;
  /** The part of the picture to weave, as fractions; null or missing = all of it. */
  crop?: CropRect | null;
  /** Rows in the width of one warp, for auto rows (docs/briefs/picture-v3.md, part A). Default 1. */
  rowsPerWarp?: number;
  /** 'weaving' reads a photo of a weaving through its thread texture (v2 only). Default 'picture'. */
  source?: 'picture' | 'weaving';
  /**
   * Weaving mode: weave a repeating pattern's repeats all the same ('auto', when one is found)
   * or read each cell on its own ('off'). Default 'off' (docs/briefs/picture-v4.md, part D).
   */
  repeat?: 'auto' | 'off';
}

/** A repeating pattern found in a photo of a weaving, and whether the grid weaves it (`on`). */
export type BuiltRepeat = RepeatSummary & { on: boolean };

/**
 * `autoH` is the row count that matches the picture's (or crop's) shape at this warp count.
 * `analysis` says how well it will weave (v2 only; null for v1).
 * `threads`: the warps and rows counted in a photo of a weaving (v2 weaving mode only).
 * `repeat`: the repeating pattern found in a photo of a weaving (v2 weaving mode only; null when none).
 */
export type BuiltPicture = PictureGrid & { autoH: number; analysis: PictureAnalysis | null; threads?: ThreadEstimate | null; repeat?: BuiltRepeat | null };

/** Where a photo of a weaving is woven (docs/briefs/picture-v3.md, part B). */
export type SuggestedCrop = WeavingCrop;

/** The platform half of the module. `picture.web.ts` and `picture.native.ts` both implement it. */
export interface MediaApi {
  /** Opens the system picker. Resolves null when the user cancels. */
  pickPicture(source: PickSource): Promise<PickedPicture | null>;
  /** Web only (drag and drop, tests). Rejects on native. */
  importPictureFile(file: Blob): Promise<PickedPicture>;
  /** Imports a `data:image/...;base64,` URL, e.g. the old web app's saved picture. */
  importPictureDataUrl(dataUrl: string): Promise<PickedPicture>;
  /** W * H averaged pixels of the picture (or its crop) as r, g, b triples (the engine's `boxAverage` output). */
  samplePicture(uri: string, W: number, H: number, crop?: CropRect | null): Promise<Float32Array>;
  buildPicture(p: BuildPictureParams): Promise<BuiltPicture>;
  /**
   * Reads the whole picture for thread texture: the woven area (`crop`, null when unsure)
   * and how much it looks like a photo of a weaving (`confidence`). Cached per picture.
   */
  suggestWeavingCrop(uri: string, imageW: number, imageH: number): Promise<SuggestedCrop>;
  /** A URI that `<Image source={{ uri }}>` can display. */
  thumbnailSource(uri: string): Promise<string>;
  deletePicture(uri: string): Promise<void>;
}
