import { resampleArea } from '@/engine/picture';
import { floatLattice, wovenTexture, type TestImage } from '@/engine/picture/testImages';
import { copy, messageFor } from './copy';
import { guarded, isImageType, PictureError, toPictureError } from './errors';
import {
  base64ToBytes,
  createBuilder,
  createCropSuggester,
  SUGGEST_SIDE,
  createSampler,
  fitWithin,
  LruCache,
  newPictureId,
  nextMacrotask,
  parseImageDataUrl,
  resolveRows,
} from './shared';

describe('PictureError and messages', () => {
  it('is a real Error subclass with a code', () => {
    const error = new PictureError('not-image');
    expect(error).toBeInstanceOf(Error);
    expect(error).toBeInstanceOf(PictureError);
    expect(error.code).toBe('not-image');
    expect(error.name).toBe('PictureError');
  });

  it('uses the reference wording', () => {
    expect(messageFor(new PictureError('unreadable'))).toBe('That picture couldn’t be read. Try a JPG or PNG.');
    expect(messageFor(new PictureError('not-image'))).toBe('That file isn’t a picture. Try a JPG or PNG.');
    expect(messageFor(new PictureError('permission'))).toBe(copy.permission);
    expect(messageFor(new Error('anything'))).toBe(copy.unreadable);
    expect(messageFor(undefined)).toBe(copy.unreadable);
  });

  it('maps unknown failures to "unreadable" and keeps PictureErrors', async () => {
    const cause = new TypeError('x');
    expect(toPictureError(cause).code).toBe('unreadable');
    expect(toPictureError(cause).cause).toBe(cause);
    const own = new PictureError('permission');
    expect(toPictureError(own)).toBe(own);
    await expect(guarded(async () => 7)).resolves.toBe(7);
    await expect(
      guarded(async () => {
        throw new Error('no');
      }),
    ).rejects.toMatchObject({ code: 'unreadable' });
    await expect(
      guarded(async () => {
        throw own;
      }),
    ).rejects.toBe(own);
  });

  it('recognises image types the way the reference does', () => {
    expect(isImageType('image/jpeg')).toBe(true);
    expect(isImageType('IMAGE/PNG')).toBe(true);
    expect(isImageType('application/pdf')).toBe(false);
    expect(isImageType('')).toBe(false);
    expect(isImageType(undefined)).toBe(false);
  });
});

describe('LruCache', () => {
  it('evicts the least recently used entry', () => {
    const cache = new LruCache<number>(2);
    cache.set('a', 1);
    cache.set('b', 2);
    expect(cache.get('a')).toBe(1);
    cache.set('c', 3);
    expect(cache.get('b')).toBeUndefined();
    expect(cache.get('a')).toBe(1);
    expect(cache.get('c')).toBe(3);
    expect(cache.size).toBe(2);
    cache.deleteWhere((k) => k === 'a');
    expect(cache.size).toBe(1);
    cache.clear();
    expect(cache.size).toBe(0);
  });
});

describe('createSampler', () => {
  const px = (W: number, H: number) => new Float32Array(W * H * 3);

  it('caches per (uri, W, H) and forgets per uri', async () => {
    const read = jest.fn(async (_uri: string, W: number, H: number) => px(W, H));
    const sampler = createSampler(read);
    await sampler.samplePicture('idb:a', 4, 5);
    await sampler.samplePicture('idb:a', 4, 5);
    await sampler.samplePicture('idb:b', 4, 5);
    expect(read).toHaveBeenCalledTimes(2);
    sampler.forget('idb:a');
    await sampler.samplePicture('idb:b', 4, 5);
    expect(read).toHaveBeenCalledTimes(2);
    await sampler.samplePicture('idb:a', 4, 5);
    expect(read).toHaveBeenCalledTimes(3);
  });

  it('maps reader failures and wrong-sized output to "unreadable"', async () => {
    const sampler = createSampler(async () => {
      throw new Error('decode failed');
    });
    await expect(sampler.samplePicture('idb:a', 4, 5)).rejects.toMatchObject({ code: 'unreadable' });
    const short = createSampler(async () => new Float32Array(3));
    await expect(short.samplePicture('idb:a', 4, 5)).rejects.toMatchObject({ code: 'unreadable' });
  });
});

describe('createBuilder', () => {
  it('waits a macrotask between sampling and quantizing', async () => {
    jest.useFakeTimers();
    try {
      const build = createBuilder(async (_uri, W, H) => new Float32Array(W * H * 3).fill(200));
      let done = false;
      const pending = build({ imageUri: 'idb:a', imageW: 10, imageH: 10, warps: 4, rows: 0, k: 2, tidy: false }).then((pic) => {
        done = true;
        return pic;
      });
      for (let i = 0; i < 20; i++) await Promise.resolve();
      expect(done).toBe(false); // sampled, but waiting for the timer
      jest.runOnlyPendingTimers();
      const pic = await pending;
      expect([pic.W, pic.H, pic.autoH]).toEqual([4, 4, 4]);
    } finally {
      jest.useRealTimers();
    }
  });

  it('nextMacrotask resolves', async () => {
    await expect(nextMacrotask()).resolves.toBeUndefined();
  });
});

describe('resolveRows', () => {
  it('follows the reference: rows || max(4, round(W * h / w))', () => {
    expect(resolveRows({ warps: 24, imageW: 320, imageH: 240, rows: 0 })).toEqual({ H: 18, autoH: 18 });
    expect(resolveRows({ warps: 24, imageW: 320, imageH: 240, rows: 40 })).toEqual({ H: 40, autoH: 18 });
    expect(resolveRows({ warps: 24, imageW: 1000, imageH: 10, rows: 0 })).toEqual({ H: 4, autoH: 4 });
  });

  it('auto rows follow the row density, on the cropped shape', () => {
    expect(resolveRows({ warps: 24, imageW: 320, imageH: 240, rows: 0, rowsPerWarp: 1.5 })).toEqual({ H: 27, autoH: 27 });
    expect(resolveRows({ warps: 24, imageW: 320, imageH: 240, rows: 0, rowsPerWarp: 2 })).toEqual({ H: 36, autoH: 36 });
    expect(resolveRows({ warps: 24, imageW: 320, imageH: 240, rows: 30, rowsPerWarp: 2 })).toEqual({ H: 30, autoH: 36 });
    // A crop half as wide as it is tall, at 1.5: 24 x 2 x 1.5.
    expect(resolveRows({ warps: 24, imageW: 200, imageH: 200, rows: 0, rowsPerWarp: 1.5, crop: { x: 0, y: 0, w: 0.5, h: 1 } }).H).toBe(72);
  });

  it('clamps to the row limits', () => {
    expect(resolveRows({ warps: 120, imageW: 10, imageH: 1000, rows: 0 })).toEqual({ H: 400, autoH: 400 });
    expect(resolveRows({ warps: 24, imageW: 100, imageH: 100, rows: 999 }).H).toBe(400);
    expect(resolveRows({ warps: 24, imageW: 100, imageH: 100, rows: 1 }).H).toBe(4);
  });
});

describe('fitWithin', () => {
  it('scales the long side down to the limit and never up', () => {
    expect(fitWithin(4000, 3000, 1024)).toMatchObject({ width: 1024, height: 768 });
    expect(fitWithin(3000, 4000, 1024)).toMatchObject({ width: 768, height: 1024 });
    expect(fitWithin(240, 300, 1024)).toEqual({ width: 240, height: 300, scale: 1 });
    expect(fitWithin(5000, 2, 1024)).toMatchObject({ width: 1024, height: 1 });
  });
});

describe('newPictureId', () => {
  it('is unique and safe in file names and URIs', () => {
    const ids = new Set<string>();
    for (let i = 0; i < 500; i++) ids.add(newPictureId(1700000000000, () => 0.5));
    expect(ids.size).toBe(500);
    for (const id of ids) expect(id).toMatch(/^p[0-9a-z]{10,}$/);
    expect(newPictureId()).not.toBe(newPictureId());
  });
});

describe('base64 and data URLs', () => {
  it('decodes base64 like Buffer does', () => {
    for (const text of ['', 'a', 'ab', 'abc', 'abcd', 'hello world!?', 'ÿ\u0000\u0080']) {
      const b64 = Buffer.from(text, 'latin1').toString('base64');
      expect(Array.from(base64ToBytes(b64))).toEqual(Array.from(Buffer.from(text, 'latin1')));
    }
    const all = Uint8Array.from({ length: 256 }, (_, i) => i);
    expect(Array.from(base64ToBytes(Buffer.from(all).toString('base64')))).toEqual(Array.from(all));
    expect(Array.from(base64ToBytes('aGVs\nbG8='))).toEqual([104, 101, 108, 108, 111]);
    expect(() => base64ToBytes('a*b=')).toThrow();
    expect(() => base64ToBytes('abcde')).toThrow();
  });

  it('parses image data URLs and rejects the rest', () => {
    const parsed = parseImageDataUrl('data:image/jpeg;base64,/9j/4A==');
    expect(parsed.mime).toBe('image/jpeg');
    expect(Array.from(parsed.bytes)).toEqual([0xff, 0xd8, 0xff, 0xe0]);
    expect(parseImageDataUrl('data:IMAGE/PNG;charset=x;base64,AAEC').mime).toBe('image/png');
    const code = (url: string) => {
      try {
        parseImageDataUrl(url);
      } catch (error) {
        return (error as PictureError).code;
      }
      return 'ok';
    };
    expect(code('data:text/html;base64,AAAA')).toBe('not-image');
    expect(code('data:image/svg+xml,<svg/>')).toBe('unreadable');
    expect(code('https://example.com/a.png')).toBe('unreadable');
    expect(code('data:image/png;base64,!!!!')).toBe('unreadable');
  });
});

describe('picture v3: weaving mode and the suggested crop', () => {
  // A weft-faced weaving filling a 360 x 480 picture, sampled with the crop applied.
  const woven = wovenTexture({ W: 360, H: 480, warps: 18, rowsPerWarp: 1.5 });
  const read = async (_uri: string, W: number, H: number, crop?: { x: number; y: number; w: number; h: number } | null) => {
    const c = crop ?? { x: 0, y: 0, w: 1, h: 1 };
    const x0 = Math.round(c.x * woven.W);
    const y0 = Math.round(c.y * woven.H);
    const cw = Math.round(c.w * woven.W);
    const ch = Math.round(c.h * woven.H);
    const cut = new Float32Array(cw * ch * 3);
    for (let y = 0; y < ch; y++) cut.set(woven.px.subarray(((y0 + y) * woven.W + x0) * 3, ((y0 + y) * woven.W + x0 + cw) * 3), y * cw * 3);
    return resampleArea(cut, cw, ch, W, H);
  };

  it('the builder counts the threads in weaving mode only', async () => {
    const build = createBuilder(read, read);
    const base = { imageUri: 'idb:w', imageW: 360, imageH: 480, warps: 18, rows: 0, k: 3, tidy: true, algo: 2 as const, rowsPerWarp: 1.5 };
    const weaving = await build({ ...base, source: 'weaving' });
    expect(Math.abs(weaving.threads!.warps! - 18)).toBeLessThanOrEqual(1);
    expect(weaving.threads!.rowsPerWarp).toBe(1.5);
    expect(weaving.analysis!.reasons.map((r) => r.code)).not.toContain('textured-photo');
    const picture = await build({ ...base, source: 'picture' });
    expect(picture.threads).toBeUndefined();
  });

  it('suggests a crop from the whole picture at the suggestion size, once per picture', async () => {
    const sizes: string[] = [];
    const suggest = createCropSuggester(async (uri, W, H, crop) => {
      sizes.push(`${W}x${H}`);
      return read(uri, W, H, crop);
    });
    const a = await suggest('idb:w', 360, 480);
    const b = await suggest('idb:w', 360, 480);
    expect(b).toBe(a);
    expect(sizes).toEqual(['360x480']); // never scaled up past the picture
    expect(a.confidence).toBeGreaterThan(0.15);
    await suggest('idb:big', 1200, 1600).catch(() => {});
    expect(sizes[1]).toBe(`${(SUGGEST_SIDE * 3) / 4}x${SUGGEST_SIDE}`);
    await expect(suggest('', 10, 10)).rejects.toMatchObject({ code: 'unreadable' });
  });
});

describe('picture v4: repeating patterns', () => {
  /** A reader for a whole test image (no crop). */
  const reader = (img: TestImage) => async (_uri: string, W: number, H: number) => resampleArea(img.px, img.W, img.H, W, H);
  const base = { imageUri: 'idb:r', rows: 0, k: 4, tidy: true, algo: 2 as const, rowsPerWarp: 1.5, source: 'weaving' as const };

  it('weaves every repeat the same when a repeat is found and the project says auto', async () => {
    const cloth = floatLattice();
    const build = createBuilder(reader(cloth), reader(cloth));
    const p = { ...base, imageW: cloth.W, imageH: cloth.H, warps: 24 };
    const on = await build({ ...p, repeat: 'auto' });
    expect(on.repeat).toMatchObject({ on: true, kind: 'centred', cells: 12, whole: true });
    expect(on.repeat!.symmetry.mirrorX).toBe(true);
    expect(on.repeat!.suggestions[0]).toEqual({ warps: 24, repeats: 2, cells: 12 });
    expect(on.palette).toHaveLength(2);
    for (let y = 0; y < on.H; y++) for (let x = 0; x + 12 < on.W; x++) expect(on.grid[y * on.W + x + 12]).toBe(on.grid[y * on.W + x]);
    // Off: the v3 grid, each cell on its own; the repeat is still reported, for the switch.
    const off = await build({ ...p, repeat: 'off' });
    expect(off.repeat).toMatchObject({ on: false, cells: 12 });
    expect(Array.from(off.grid)).not.toEqual(Array.from(on.grid));
    const v3 = await build(p);
    expect(Array.from(v3.grid)).toEqual(Array.from(off.grid));
    // A plain picture never looks for one.
    expect((await build({ ...p, source: 'picture', repeat: 'auto' })).repeat).toBeUndefined();
  });

  it('leaves a picture with no repeat exactly as v3 wove it', async () => {
    const woven = wovenTexture({ W: 360, H: 480, warps: 18, rowsPerWarp: 1.5 });
    const build = createBuilder(reader(woven), reader(woven));
    const p = { ...base, imageW: 360, imageH: 480, warps: 18 };
    const auto = await build({ ...p, repeat: 'auto' });
    const off = await build({ ...p, repeat: 'off' });
    expect(auto.repeat).toBeNull();
    expect(auto).toEqual(off);
    expect(Array.from(auto.grid)).toEqual(Array.from((await build(p)).grid));
  });
});
