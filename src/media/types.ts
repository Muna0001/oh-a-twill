import type { CropRect, PictureAnalysis } from '@/engine/picture';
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
}

/**
 * `autoH` is the row count that matches the picture's (or crop's) shape at this warp count.
 * `analysis` says how well it will weave (v2 only; null for v1).
 */
export type BuiltPicture = PictureGrid & { autoH: number; analysis: PictureAnalysis | null };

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
  /** A URI that `<Image source={{ uri }}>` can display. */
  thumbnailSource(uri: string): Promise<string>;
  deletePicture(uri: string): Promise<void>;
}
