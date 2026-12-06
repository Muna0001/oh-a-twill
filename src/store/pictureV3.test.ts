/** Picture v3 fields: row density (rowsPerWarp) and source (docs/briefs/picture-v3.md, parts A and B). */
import AsyncStorage from '@react-native-async-storage/async-storage';

import { NEW_ROWS_PER_WARP, PROJECTS_KEY, PROJECTS_VERSION, rehydrateStores, resetStoresForTests, useProjects } from './index';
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

/** A picture project as version 4 saved it. */
const v4Picture = {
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
  algo: 2,
  crop: { x: 0.1, y: 0.1, w: 0.5, h: 0.5 },
  weaveAnyway: false,
  createdAt: 1,
  updatedAt: 2,
};

describe('saved state, v4 → v5', () => {
  it('existing pictures keep square cells and are plain pictures; patterns are untouched', async () => {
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
    await AsyncStorage.setItem(PROJECTS_KEY, JSON.stringify({ version: 4, state: { projects: { pic: v4Picture, pat }, order: ['pic', 'pat'], lastOpenedId: null } }));
    await rehydrateStores();
    expect(picture('pic')).toEqual({ ...v4Picture, rowsPerWarp: 1, source: 'picture', repeat: 'off' });
    expect(P().projects.pat).toEqual(pat);
    P().rename('pic', 'Owl 2');
    await flush();
    const saved = JSON.parse((await AsyncStorage.getItem(PROJECTS_KEY))!);
    expect(saved.version).toBe(PROJECTS_VERSION);
    expect(PROJECTS_VERSION).toBe(6);
    expect(saved.state.projects.pic).toMatchObject({ rowsPerWarp: 1, source: 'picture', repeat: 'off' });
  });

  it('a v5 project keeps its values; bad ones are repaired', async () => {
    const good = { ...v4Picture, id: 'good', rowsPerWarp: 2, source: 'weaving' };
    const bad = { ...v4Picture, id: 'bad', rowsPerWarp: 'lots', source: 'video' };
    const high = { ...v4Picture, id: 'high', rowsPerWarp: 9, source: 'picture' };
    await AsyncStorage.setItem(PROJECTS_KEY, JSON.stringify({ version: 5, state: { projects: { good, bad, high }, order: [], lastOpenedId: null } }));
    await rehydrateStores();
    expect(picture('good')).toMatchObject({ rowsPerWarp: 2, source: 'weaving' });
    expect(picture('bad')).toMatchObject({ rowsPerWarp: 1, source: 'picture', repeat: 'off' });
    expect(picture('high').rowsPerWarp).toBe(2);
  });
});

describe('new picture projects', () => {
  it('pack 1.5 rows per warp and are plain pictures', () => {
    expect(NEW_ROWS_PER_WARP).toBe(1.5);
    expect(picture(P().createPicture())).toMatchObject({ rowsPerWarp: 1.5, source: 'picture' });
  });

  it('take explicit values', () => {
    expect(picture(P().createPicture({ rowsPerWarp: 2, source: 'weaving' }))).toMatchObject({ rowsPerWarp: 2, source: 'weaving' });
    expect(picture(P().createPicture({ rowsPerWarp: 1 })).rowsPerWarp).toBe(1);
  });
});

describe('updatePicture', () => {
  const start = () => {
    const id = P().createPicture({ imageUri: 'file:///a.jpg', imageW: 400, imageH: 300, twining: false });
    P().setRow(id, 9);
    return id;
  };

  it('row density keeps the row, like warps and rows; a shorter picture then clamps it', () => {
    const id = start();
    P().updatePicture(id, { warps: 30 });
    expect(picture(id).row).toBe(9);
    P().updatePicture(id, { rows: 40 });
    expect(picture(id).row).toBe(9);
    P().updatePicture(id, { rowsPerWarp: 1 });
    expect(picture(id)).toMatchObject({ rowsPerWarp: 1, row: 9 });
    P().updatePicture(id, { rowsPerWarp: 2 });
    expect(picture(id)).toMatchObject({ rowsPerWarp: 2, row: 9 });
    // The grid is rebuilt, and its new height pulls the row back, as for warps and rows.
    P().clampPictureRow(id, 6);
    expect(picture(id).row).toBe(7);
  });

  it('row density is clamped to 1..2; garbage is ignored', () => {
    const id = start();
    P().updatePicture(id, { rowsPerWarp: 0.2 });
    expect(picture(id).rowsPerWarp).toBe(1);
    P().updatePicture(id, { rowsPerWarp: Number.NaN });
    expect(picture(id).rowsPerWarp).toBe(1);
    P().updatePicture(id, { rowsPerWarp: 3 });
    expect(picture(id).rowsPerWarp).toBe(2);
  });

  it('source is set with the picture, and a new picture goes back to a plain picture', () => {
    const id = start();
    P().updatePicture(id, { source: 'weaving' });
    expect(picture(id)).toMatchObject({ source: 'weaving', row: 9 });
    P().updatePicture(id, { imageUri: 'file:///b.jpg', imageW: 100, imageH: 100 });
    expect(picture(id)).toMatchObject({ source: 'picture', row: 1 });
    P().updatePicture(id, { imageUri: 'file:///c.jpg', imageW: 100, imageH: 100, source: 'weaving' });
    expect(picture(id).source).toBe('weaving');
  });
});
