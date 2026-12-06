/** Picture matching v2 fields: algo, crop, weaveAnyway (docs/briefs/picture-v2.md, part D). */
import AsyncStorage from '@react-native-async-storage/async-storage';

import { PROJECTS_KEY, PROJECTS_VERSION, rehydrateStores, resetStoresForTests, useProjects } from './index';
import type { PictureProject } from './index';

jest.mock('@react-native-async-storage/async-storage', () =>
  jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);

const P = () => useProjects.getState();
const picture = (id: string) => P().projects[id] as PictureProject;
const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(async () => {
  await resetStoresForTests();
  await flush();
  await AsyncStorage.clear();
});

describe('new picture projects', () => {
  it('use v2 matching, uncropped', () => {
    const id = P().createPicture();
    expect(picture(id)).toMatchObject({ algo: 2, crop: null, weaveAnyway: false });
  });

  it('take an explicit algo; twining has nothing to do with it', () => {
    expect(picture(P().createPicture({ twining: false, row: 7 })).algo).toBe(2);
    expect(picture(P().createPicture({ algo: 1 })).algo).toBe(1);
  });

  it('take a crop, clamped to the picture', () => {
    const id = P().createPicture({ crop: { x: 0.2, y: 0.3, w: 0.9, h: 0.5 } });
    expect(picture(id).crop).toEqual({ x: 0.2, y: 0.3, w: 0.8, h: 0.5 });
  });
});

describe('updatePicture', () => {
  const start = () => {
    const id = P().createPicture({ imageUri: 'file:///a.jpg', imageW: 400, imageH: 300, twining: false, algo: 1 });
    P().setRow(id, 9);
    return id;
  };

  it('sets and clears the crop without moving the row', () => {
    const id = start();
    P().updatePicture(id, { crop: { x: 0.1, y: 0.1, w: 0.5, h: 0.5 } });
    expect(picture(id)).toMatchObject({ crop: { x: 0.1, y: 0.1, w: 0.5, h: 0.5 }, row: 9 });
    P().updatePicture(id, { crop: null });
    expect(picture(id).crop).toBeNull();
    // The whole picture, or one too small to weave, is no crop.
    P().updatePicture(id, { crop: { x: 0, y: 0, w: 1, h: 1 } });
    expect(picture(id).crop).toBeNull();
    P().updatePicture(id, { crop: { x: 0.5, y: 0.5, w: 0.001, h: 0.5 } });
    expect(picture(id).crop).toBeNull();
  });

  it('switching to v2 ("Use it") goes back to row 1; keeping v1 changes nothing', () => {
    const id = start();
    P().updatePicture(id, { algo: 1 });
    expect(picture(id).row).toBe(9);
    P().updatePicture(id, { algo: 2 });
    expect(picture(id)).toMatchObject({ algo: 2, row: 1 });
  });

  it('remembers "Weave it anyway" until a new picture is chosen, which also clears the crop', () => {
    const id = start();
    P().updatePicture(id, { weaveAnyway: true, crop: { x: 0.1, y: 0.1, w: 0.5, h: 0.5 } });
    P().updatePicture(id, { warps: 40 });
    expect(picture(id)).toMatchObject({ weaveAnyway: true, warps: 40 });
    P().updatePicture(id, { imageUri: 'file:///b.jpg', imageW: 100, imageH: 100 });
    expect(picture(id)).toMatchObject({ weaveAnyway: false, crop: null, row: 1, algo: 1 });
  });

  it('a duplicate gets its own copy of the crop', () => {
    const id = start();
    P().updatePicture(id, { crop: { x: 0.1, y: 0.1, w: 0.5, h: 0.5 } });
    const copy = P().duplicate(id)!;
    expect(picture(copy).crop).toEqual(picture(id).crop);
    expect(picture(copy).crop).not.toBe(picture(id).crop);
  });
});

describe('saved state', () => {
  it('v3 → v4: existing pictures keep the old matching, uncropped; patterns are untouched', async () => {
    const pic = {
      id: 'pic',
      kind: 'picture',
      name: 'Owl',
      warps: 24,
      row: 12,
      imageUri: 'file:///owl.jpg',
      imageW: 320,
      imageH: 400,
      rows: 0,
      k: 4,
      tidy: true,
      weave: 'twill22',
      twining: { enabled: false, phase: 'weave', row: 1 },
      createdAt: 1,
      updatedAt: 2,
    };
    const pat = {
      id: 'pat',
      kind: 'pattern',
      name: 'Plain',
      warps: 24,
      row: 3,
      stitchId: 'plain',
      setup: { start: 0, mirror: false, side: 'left' },
      colors: ['#9BD8A9', '#41413F'],
      twining: { enabled: false, phase: 'weave', row: 1 },
      createdAt: 1,
      updatedAt: 3,
    };
    await AsyncStorage.setItem(PROJECTS_KEY, JSON.stringify({ version: 3, state: { projects: { pic, pat }, order: ['pat', 'pic'], lastOpenedId: 'pic' } }));
    await rehydrateStores();
    // v4 → v5 runs too (see pictureV3.test.ts): square cells, a plain picture.
    expect(picture('pic')).toEqual({ ...pic, algo: 1, crop: null, weaveAnyway: false, rowsPerWarp: 1, source: 'picture', repeat: 'off' });
    expect(P().projects.pat).toEqual(pat);
    expect(P().order).toEqual(['pat', 'pic']);
    P().rename('pat', 'Plain 2');
    await flush();
    const saved = JSON.parse((await AsyncStorage.getItem(PROJECTS_KEY))!);
    expect(saved.version).toBe(PROJECTS_VERSION);
    expect(PROJECTS_VERSION).toBe(6);
    expect(saved.state.projects.pic).toMatchObject({ algo: 1, crop: null });
  });

  it('bad saved values are repaired', async () => {
    const pic = {
      id: 'pic',
      kind: 'picture',
      name: 'Owl',
      warps: 24,
      row: 1,
      imageUri: null,
      imageW: 0,
      imageH: 0,
      rows: 0,
      k: 4,
      tidy: true,
      weave: 'twill22',
      twining: { enabled: false, phase: 'weave', row: 1 },
      algo: 7,
      crop: { x: 'a', y: -1, w: 2, h: 0.5 },
      weaveAnyway: 'yes',
      createdAt: 1,
      updatedAt: 2,
    };
    await AsyncStorage.setItem(PROJECTS_KEY, JSON.stringify({ version: 4, state: { projects: { pic }, order: ['pic'], lastOpenedId: null } }));
    await rehydrateStores();
    expect(picture('pic')).toMatchObject({ algo: 1, crop: { x: 0, y: 0, w: 1, h: 0.5 }, weaveAnyway: false });
  });
});
