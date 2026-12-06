import {
  analyzePicture,
  analyzeRepeat,
  autoRows,
  cleanCrop,
  fitPalette,
  preparePicture,
  quantize,
  repeatGrid,
  repeatOf,
  repeatSummary,
  sourceSize,
  suggestWeavingCrop,
  toPictureGrid,
  voteGrid,
  type CropRect,
  type PictureModel,
  type PreparedPicture,
} from '@/engine/picture';
import { LIMITS } from '@/engine/types';

import { guarded, PictureError } from './errors';
import type { BuildPictureParams, BuiltPicture, SuggestedCrop } from './types';

/** The reference samples the picture at 4x the grid and averages 4 x 4 blocks. */
export const SAMPLE_FACTOR = 4;
/** Stored pictures are at most this many pixels on the long side. */
export const MAX_STORED_SIDE = 1024;
export const JPEG_QUALITY = 0.9;
export const SAMPLE_CACHE_SIZE = 4;

/** A small least-recently-used cache. */
export class LruCache<V> {
  private readonly map = new Map<string, V>();

  constructor(private readonly limit: number) {}

  get(key: string): V | undefined {
    const value = this.map.get(key);
    if (value === undefined) return undefined;
    this.map.delete(key);
    this.map.set(key, value);
    return value;
  }

  set(key: string, value: V): void {
    this.map.delete(key);
    this.map.set(key, value);
    while (this.map.size > this.limit) {
      const oldest = this.map.keys().next();
      if (oldest.done) break;
      this.map.delete(oldest.value);
    }
  }

  delete(key: string): void {
    this.map.delete(key);
  }

  deleteWhere(match: (key: string) => boolean): void {
    for (const key of [...this.map.keys()]) if (match(key)) this.map.delete(key);
  }

  clear(): void {
    this.map.clear();
  }

  get size(): number {
    return this.map.size;
  }
}

function cropKey(crop: CropRect | null | undefined): string {
  const c = cleanCrop(crop);
  return c ? [c.x, c.y, c.w, c.h].map((v) => v.toFixed(4)).join(',') : 'all';
}

function sampleKey(uri: string, W: number, H: number, crop: CropRect | null | undefined, factor: number): string {
  return `${W}x${H}x${factor}|${cropKey(crop)}|${uri}`;
}

/**
 * The platform half of sampling: draw the picture (or the `crop` of it) onto
 * white at (W * factor) x (H * factor) and average factor x factor blocks
 * (`boxAverage`). Returns W * H r, g, b triples.
 */
export type ReadPixels = (uri: string, W: number, H: number, crop: CropRect | null, factor: number) => Promise<Float32Array>;

/**
 * Wraps a platform sampler with a (uri, crop, W, H) cache, so changing k or tidy
 * does not read the image again. Concurrent calls share one read. Failures
 * are not cached and come out as PictureError.
 */
export function createSampler(read: ReadPixels) {
  const cache = new LruCache<Promise<Float32Array>>(SAMPLE_CACHE_SIZE);

  function sample(uri: string, W: number, H: number, crop: CropRect | null | undefined, factor: number): Promise<Float32Array> {
    const clean = cleanCrop(crop);
    const key = sampleKey(uri, W, H, clean, factor);
    const hit = cache.get(key);
    if (hit) return hit;
    const pending = guarded(async () => {
      if (!uri || !Number.isInteger(W) || !Number.isInteger(H) || W < 1 || H < 1) throw new PictureError('unreadable');
      const px = await read(uri, W, H, clean, factor);
      if (px.length !== W * H * 3) throw new PictureError('unreadable');
      return px;
    });
    cache.set(key, pending);
    pending.catch(() => {
      if (cache.get(key) === pending) cache.delete(key);
    });
    return pending;
  }

  /** v1: W * H pixels, each the average of a 4 x 4 block (the reference's sampling). */
  function samplePicture(uri: string, W: number, H: number, crop?: CropRect | null): Promise<Float32Array> {
    return sample(uri, W, H, crop, SAMPLE_FACTOR);
  }

  /** v2: the source, W x H pixels (see `sourceSize`), one sample per pixel. */
  function sampleSource(uri: string, W: number, H: number, crop?: CropRect | null): Promise<Float32Array> {
    return sample(uri, W, H, crop, 1);
  }

  function forget(uri: string): void {
    cache.deleteWhere((key) => key.endsWith(`|${uri}`));
  }

  return { samplePicture, sampleSource, forget, clear: () => cache.clear() };
}

/** Lets the UI paint (a spinner, say) before a long synchronous step. */
export function nextMacrotask(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

/** The size of the part of the picture that is woven: the crop of imageW x imageH. */
export function croppedSize(p: { imageW: number; imageH: number; crop?: CropRect | null }): { w: number; h: number } {
  const c = cleanCrop(p.crop);
  return c ? { w: p.imageW * c.w, h: p.imageH * c.h } : { w: p.imageW, h: p.imageH };
}

/**
 * Grid height: the chosen row count, or, when `rows` is 0, the shape of the picture (or its
 * crop) with `rowsPerWarp` rows in the width of one warp.
 */
export function resolveRows(p: Pick<BuildPictureParams, 'imageW' | 'imageH' | 'warps' | 'rows' | 'crop' | 'rowsPerWarp'>): { H: number; autoH: number } {
  const { min, max } = LIMITS.rows;
  const { w, h } = croppedSize(p);
  const autoH = clamp(autoRows(p.warps, w, h, p.rowsPerWarp ?? 1), min, max);
  const H = p.rows ? clamp(Math.round(p.rows), min, max) : autoH;
  return { H, autoH };
}

/** Prepared sources and fitted palettes for v2, per picture, crop (and k). */
const MODEL_CACHE_SIZE = 6;

/**
 * Builds a grid. v1 (the default): samplePicture, then quantize, the same steps as
 * `processPic` in the reference. v2: the source is sampled once per picture and
 * crop, the palette fitted once per k, and each warp count only votes and is scored.
 */
export function createBuilder(
  samplePicture: (uri: string, W: number, H: number, crop?: CropRect | null) => Promise<Float32Array>,
  sampleSource?: (uri: string, W: number, H: number, crop?: CropRect | null) => Promise<Float32Array>,
) {
  const prepared = new LruCache<Promise<PreparedPicture>>(MODEL_CACHE_SIZE);
  const models = new LruCache<Promise<PictureModel>>(MODEL_CACHE_SIZE);

  function modelFor(p: BuildPictureParams, crop: CropRect | null): Promise<PictureModel> {
    const read = sampleSource ?? ((uri, W, H, c) => samplePicture(uri, W, H, c));
    const weaving = p.source === 'weaving';
    const base = `${weaving ? 'weaving' : 'picture'}|${cropKey(crop)}|${p.imageUri}`;
    const key = `${Math.max(2, Math.min(8, Math.round(p.k)))}|${base}`;
    const hit = models.get(key);
    if (hit) return hit;
    let prep = prepared.get(base);
    if (!prep) {
      const { w, h } = croppedSize({ ...p, crop });
      const size = sourceSize(w, h);
      prep = read(p.imageUri, size.W, size.H, crop).then(async (px) => {
        await nextMacrotask();
        return preparePicture(px, size.W, size.H, { weaving });
      });
      prepared.set(base, prep);
      prep.catch(() => prepared.delete(base));
    }
    const pending = prep.then(async (pp) => {
      await nextMacrotask();
      return fitPalette(pp, p.k);
    });
    models.set(key, pending);
    pending.catch(() => models.delete(key));
    return pending;
  }

  function buildPicture(p: BuildPictureParams): Promise<BuiltPicture> {
    return guarded(async () => {
      const W = Math.round(p.warps);
      if (!p.imageUri || !(W >= 1) || !(p.imageW > 0) || !(p.imageH > 0)) throw new PictureError('unreadable');
      const crop = cleanCrop(p.crop);
      const { H, autoH } = resolveRows({ ...p, warps: W, crop });
      if (p.algo !== 2) {
        const px = await samplePicture(p.imageUri, W, H, crop);
        await nextMacrotask();
        return { ...quantize(px, W, H, p.k, p.tidy), autoH, analysis: null };
      }
      const model = await modelFor(p, crop);
      await nextMacrotask();
      const { w, h } = croppedSize({ ...p, crop });
      const opts = { warps: W, rows: H, autoRows: H === autoH, tidy: p.tidy, aspect: w / h, rowsPerWarp: p.rowsPerWarp ?? 1 };
      if (p.source !== 'weaving') {
        const cells = voteGrid(model, W, H, p.tidy);
        return { ...toPictureGrid(model, cells, W, H), autoH, analysis: analyzePicture(model, { ...opts, cells }) };
      }
      const threads = model.prepared.threads ?? null;
      // A repeating pattern (picture-v4): every repeat woven the same, unless switched off.
      const rep = repeatOf(model);
      if (rep && p.repeat === 'auto') {
        const grid = repeatGrid(rep, W, H);
        const repeat = { ...repeatSummary(rep, W, H), on: true };
        return { ...toPictureGrid(model, grid.cells, W, H), autoH, analysis: analyzeRepeat(model, rep, grid, opts), threads, repeat };
      }
      const cells = voteGrid(model, W, H, p.tidy);
      const repeat = rep ? { ...repeatSummary(rep, W, H), on: false } : null;
      return { ...toPictureGrid(model, cells, W, H), autoH, analysis: analyzePicture(model, { ...opts, cells }), threads, repeat };
    });
  }

  /** Drops everything cached for a picture. */
  function forget(uri: string): void {
    prepared.deleteWhere((key) => key.endsWith(`|${uri}`));
    models.deleteWhere((key) => key.endsWith(`|${uri}`));
  }

  return Object.assign(buildPicture, { forget, clear: () => (prepared.clear(), models.clear()) });
}

/** The suggested crop reads the whole picture at this size on the long side. */
export const SUGGEST_SIDE = 640;

/**
 * `suggestWeavingCrop` for a stored picture: the whole picture sampled at `SUGGEST_SIDE`
 * on the long side, then read by the engine. One result per picture is kept.
 */
export function createCropSuggester(sampleSource: (uri: string, W: number, H: number, crop?: CropRect | null) => Promise<Float32Array>) {
  const cache = new LruCache<Promise<SuggestedCrop>>(SAMPLE_CACHE_SIZE);

  function suggest(uri: string, imageW: number, imageH: number): Promise<SuggestedCrop> {
    const key = `${imageW}x${imageH}|${uri}`;
    const hit = cache.get(key);
    if (hit) return hit;
    const pending = guarded(async () => {
      if (!uri || !(imageW > 0) || !(imageH > 0)) throw new PictureError('unreadable');
      const { width: W, height: H } = fitWithin(imageW, imageH, SUGGEST_SIDE);
      const px = await sampleSource(uri, W, H, null);
      await nextMacrotask();
      return suggestWeavingCrop(px, W, H);
    });
    cache.set(key, pending);
    pending.catch(() => {
      if (cache.get(key) === pending) cache.delete(key);
    });
    return pending;
  }

  function forget(uri: string): void {
    cache.deleteWhere((key) => key.endsWith(`|${uri}`));
  }

  return Object.assign(suggest, { forget, clear: () => cache.clear() });
}

/** Longest side scaled down to `max`; never scaled up. Mirrors the reference's rounding. */
export function fitWithin(width: number, height: number, max: number): { width: number; height: number; scale: number } {
  const scale = Math.min(1, max / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)), scale };
}

let idCounter = 0;

/** A new id for a stored picture: sortable by time, safe in file names and URIs. */
export function newPictureId(now: number = Date.now(), random: () => number = Math.random): string {
  idCounter = (idCounter + 1) % 1296;
  const rand = Math.floor(random() * 36 ** 6)
    .toString(36)
    .padStart(6, '0');
  return `p${now.toString(36)}${idCounter.toString(36).padStart(2, '0')}${rand}`;
}

export interface ParsedDataUrl {
  mime: string;
  bytes: Uint8Array<ArrayBuffer>;
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
let b64Lookup: Int16Array | null = null;

/** Base64 to bytes without relying on `atob` or `Buffer`. Throws on invalid input. */
export function base64ToBytes(base64: string): Uint8Array<ArrayBuffer> {
  if (!b64Lookup) {
    b64Lookup = new Int16Array(128).fill(-1);
    for (let i = 0; i < B64.length; i++) b64Lookup[B64.charCodeAt(i)] = i;
    b64Lookup['-'.charCodeAt(0)] = 62;
    b64Lookup['_'.charCodeAt(0)] = 63;
  }
  const s = base64.replace(/[\s=]+/g, '');
  if (s.length % 4 === 1) throw new Error('Invalid base64 length');
  const out = new Uint8Array(Math.floor((s.length * 3) / 4));
  let o = 0;
  let acc = 0;
  let bits = 0;
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    const v = code < 128 ? b64Lookup[code] : -1;
    if (v < 0) throw new Error('Invalid base64 character');
    acc = (acc << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[o++] = (acc >> bits) & 0xff;
    }
  }
  return out;
}

/** Splits a base64 `data:` URL. Throws 'not-image' for other types, 'unreadable' when malformed. */
export function parseImageDataUrl(dataUrl: string): ParsedDataUrl {
  const m = /^data:([^;,]*)((?:;[^;,]*)*),/i.exec(dataUrl);
  if (!m) throw new PictureError('unreadable');
  const mime = m[1].trim().toLowerCase();
  if (!mime.startsWith('image/')) throw new PictureError('not-image');
  if (!/;base64$/i.test(m[2])) throw new PictureError('unreadable');
  try {
    return { mime, bytes: base64ToBytes(dataUrl.slice(m[0].length)) };
  } catch (error) {
    throw new PictureError('unreadable', error);
  }
}
