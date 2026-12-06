/** Picture v4 field: repeat (docs/briefs/picture-v4.md, part D). */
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

/** A picture project as version 5 saved it. */
const v5Picture = {
  id: 'pic',
  kind: 'picture',
  name: 'Diamonds',
  warps: 24,
  row: 12,
  imageUri: 'file:///cloth.jpg',
  imageW: 476,
  imageH: 451,
  rows: 0,
  k: 4,
  tidy: true,
  weave: 'twill22',
  twining: { enabled: false, phase: 'weave', row: 1 },
  algo: 2,
  crop: null,
  weaveAnyway: false,
  rowsPerWarp: 1.5,
  source: 'weaving',
  createdAt: 1,
  updatedAt: 2,
};

describe('saved state, v5 → v6', () => {
  it('existing pictures read each cell on its own (repeat off), so their grid never changes; patterns are untouched', async () => {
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
    await AsyncStorage.setItem(PROJECTS_KEY, JSON.stringify({ version: 5, state: { projects: { pic: v5Picture, pat }, order: ['pic', 'pat'], lastOpenedId: null } }));
    await rehydrateStores();
    expect(picture('pic')).toEqual({ ...v5Picture, repeat: 'off' });
    expect(P().projects.pat).toEqual(pat);
    P().rename('pic', 'Diamonds 2');
    await flush();
    const saved = JSON.parse((await AsyncStorage.getItem(PROJECTS_KEY))!);
    expect(saved.version).toBe(PROJECTS_VERSION);
    expect(PROJECTS_VERSION).toBe(6);
    expect(saved.state.projects.pic.repeat).toBe('off');
  });

  it('a v6 project keeps its value; a bad or missing one is off', async () => {
    const auto = { ...v5Picture, id: 'auto', repeat: 'auto' };
    const off = { ...v5Picture, id: 'off', repeat: 'off' };
    const bad = { ...v5Picture, id: 'bad', repeat: 'sometimes' };
    const missing = { ...v5Picture, id: 'missing' };
    await AsyncStorage.setItem(PROJECTS_KEY, JSON.stringify({ version: 6, state: { projects: { auto, off, bad, missing }, order: [], lastOpenedId: null } }));
    await rehydrateStores();
    expect(picture('auto').repeat).toBe('auto');
    expect(picture('off').repeat).toBe('off');
    expect(picture('bad').repeat).toBe('off');
    expect(picture('missing').repeat).toBe('off');
  });
});

describe('new picture projects', () => {
  it('weave repeats the same by default', () => {
    expect(picture(P().createPicture()).repeat).toBe('auto');
    expect(picture(P().createPicture({ repeat: 'off' })).repeat).toBe('off');
  });
});

describe('updatePicture', () => {
  it('the switch keeps the row, like warps and rows; a new picture goes back to auto', () => {
    const id = P().createPicture({ imageUri: 'file:///a.jpg', imageW: 400, imageH: 300, source: 'weaving', twining: false });
    P().setRow(id, 9);
    P().updatePicture(id, { repeat: 'off' });
    expect(picture(id)).toMatchObject({ repeat: 'off', row: 9 });
    P().updatePicture(id, { repeat: 'auto' });
    expect(picture(id)).toMatchObject({ repeat: 'auto', row: 9 });
    P().updatePicture(id, { repeat: 'off' });
    P().updatePicture(id, { imageUri: 'file:///b.jpg', imageW: 100, imageH: 100 });
    expect(picture(id)).toMatchObject({ repeat: 'auto', row: 1 });
    // Garbage is ignored.
    P().updatePicture(id, { repeat: 'never' as never });
    expect(picture(id).repeat).toBe('auto');
  });
});
