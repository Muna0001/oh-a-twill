import AsyncStorage from '@react-native-async-storage/async-storage';

import { PROJECTS_KEY, PROJECTS_VERSION, rehydrateStores, resetStoresForTests, useProjects } from './index';
import type { Project, Twining } from './index';

jest.mock('@react-native-async-storage/async-storage', () =>
  jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);

const P = () => useProjects.getState();
const get = (id: string): Project => P().projects[id]!;
/** [phase, twining row, project row] — the twining row only in start and end. */
const at = (id: string): [string, number | null, number] => {
  const p = get(id);
  const t = p.twining.phase === 'start' || p.twining.phase === 'end' ? p.twining.row : null;
  return [p.twining.phase, t, p.row];
};
const flush = () => new Promise((r) => setTimeout(r, 0));
const OFF: Twining = { enabled: false, phase: 'weave', row: 1 };

beforeEach(async () => {
  jest.useRealTimers();
  await resetStoresForTests();
  await flush();
  await AsyncStorage.clear();
});

describe('new projects', () => {
  it('start with twining on, at start twining row 1', () => {
    const a = P().createPattern({ stitchId: 'twill22', name: 'A' });
    const b = P().createPicture();
    expect(get(a).twining).toEqual({ enabled: true, phase: 'start', row: 1 });
    expect(get(b).twining).toEqual({ enabled: true, phase: 'start', row: 1 });
    expect(get(a).row).toBe(1);
  });

  it('can be made without twining, and a project already under way skips the start', () => {
    expect(get(P().createPattern({ stitchId: 'plain', name: 'A', twining: false })).twining).toEqual(OFF);
    expect(get(P().createPattern({ stitchId: 'plain', name: 'B', row: 17 })).twining).toEqual({ enabled: true, phase: 'weave', row: 1 });
  });

  it('a duplicate copies the twining state', () => {
    const a = P().createPattern({ stitchId: 'plain', name: 'A' });
    P().nextRow(a);
    const b = P().duplicate(a)!;
    expect(get(b).twining).toEqual(get(a).twining);
    expect(get(b).twining).not.toBe(get(a).twining);
  });
});

describe('pattern projects: start → weave → end → done', () => {
  it('walks forward through every phase', () => {
    const id = P().createPattern({ stitchId: 'twill22', name: 'A' });
    expect(at(id)).toEqual(['start', 1, 1]);
    P().nextRow(id);
    expect(at(id)).toEqual(['start', 2, 1]);
    P().nextRow(id);
    expect(at(id)).toEqual(['weave', null, 1]);
    P().nextRow(id);
    P().nextRow(id);
    expect(at(id)).toEqual(['weave', null, 3]);
    P().finish(id);
    expect(at(id)).toEqual(['end', 1, 3]);
    P().nextRow(id);
    expect(at(id)).toEqual(['end', 2, 3]);
    P().nextRow(id);
    expect(at(id)).toEqual(['done', null, 3]);
    const before = P().projects;
    P().nextRow(id);
    expect(P().projects).toBe(before);
  });

  it('walks back through every boundary', () => {
    const id = P().createPattern({ stitchId: 'twill22', name: 'A' });
    for (let i = 0; i < 4; i++) P().nextRow(id); // start 1, start 2, row 1, row 2, row 3
    P().finish(id);
    P().nextRow(id);
    P().nextRow(id);
    expect(at(id)).toEqual(['done', null, 3]);
    P().prevRow(id);
    expect(at(id)).toEqual(['end', 2, 3]);
    P().prevRow(id);
    expect(at(id)).toEqual(['end', 1, 3]);
    // Back on the first finish row returns to the last pattern row.
    P().prevRow(id);
    expect(at(id)).toEqual(['weave', null, 3]);
    P().prevRow(id);
    P().prevRow(id);
    expect(at(id)).toEqual(['weave', null, 1]);
    // Back on pattern row 1 goes into the start twining.
    P().prevRow(id);
    expect(at(id)).toEqual(['start', 2, 1]);
    P().prevRow(id);
    expect(at(id)).toEqual(['start', 1, 1]);
    const before = P().projects;
    P().prevRow(id);
    expect(P().projects).toBe(before);
  });

  it('without twining: Back stops at row 1, finish goes straight to done, and back from done is the last row', () => {
    const id = P().createPattern({ stitchId: 'twill22', name: 'A', twining: false });
    const before = P().projects;
    P().prevRow(id);
    expect(P().projects).toBe(before);
    P().nextRow(id);
    P().finish(id);
    expect(at(id)).toEqual(['done', null, 2]);
    P().prevRow(id);
    expect(at(id)).toEqual(['weave', null, 2]);
  });

  it('finish only works while weaving; resume returns to the last pattern row', () => {
    const id = P().createPattern({ stitchId: 'twill22', name: 'A' });
    const before = P().projects;
    P().finish(id); // still in the start twining
    P().resume(id);
    expect(P().projects).toBe(before);
    P().setRow(id, 9);
    P().finish(id);
    P().resume(id);
    expect(at(id)).toEqual(['weave', null, 9]);
    P().finish(id);
    P().nextRow(id);
    P().nextRow(id);
    P().resume(id);
    expect(at(id)).toEqual(['weave', null, 9]);
  });

  it('setRow (the drawdown, Back to row 1) always lands in the pattern', () => {
    const id = P().createPattern({ stitchId: 'twill22', name: 'A' });
    P().setRow(id, 1);
    expect(at(id)).toEqual(['weave', null, 1]);
    P().setRow(id, 6);
    P().finish(id);
    P().setRow(id, 1);
    expect(at(id)).toEqual(['weave', null, 1]);
  });

  it('a new stitch or start row resets to row 1 and leaves the finish', () => {
    const id = P().createPattern({ stitchId: 'twill22', name: 'A' });
    P().setRow(id, 5);
    P().finish(id);
    P().updatePattern(id, { stitchId: 'plain' });
    expect(at(id)).toEqual(['weave', null, 1]);
    // In the start twining a reset changes nothing about the twining.
    const b = P().createPattern({ stitchId: 'twill22', name: 'B' });
    P().nextRow(b);
    P().updatePattern(b, { setup: { start: 2 } });
    expect(at(b)).toEqual(['start', 2, 1]);
  });
});

describe('setTwining', () => {
  it('on at row 1 before anything is woven moves to the start twining', () => {
    const id = P().createPattern({ stitchId: 'twill22', name: 'A', twining: false });
    P().setTwining(id, true);
    expect(get(id).twining).toEqual({ enabled: true, phase: 'start', row: 1 });
  });

  it('on later only affects the finish', () => {
    const id = P().createPattern({ stitchId: 'twill22', name: 'A', twining: false });
    P().setRow(id, 4);
    P().setTwining(id, true);
    expect(get(id).twining).toEqual({ enabled: true, phase: 'weave', row: 1 });
    expect(get(id).row).toBe(4);
    P().finish(id);
    expect(at(id)).toEqual(['end', 1, 4]);
  });

  it('off during the start twining jumps to row 1; off during the finish jumps to done', () => {
    const a = P().createPattern({ stitchId: 'twill22', name: 'A' });
    P().nextRow(a);
    P().setTwining(a, false);
    expect(get(a).twining).toEqual(OFF);
    expect(get(a).row).toBe(1);

    const b = P().createPattern({ stitchId: 'twill22', name: 'B' });
    P().setRow(b, 7);
    P().finish(b);
    P().nextRow(b);
    P().setTwining(b, false);
    expect(get(b).twining).toEqual({ enabled: false, phase: 'done', row: 1 });
    expect(get(b).row).toBe(7);
  });

  it('off while weaving keeps the place; the same value again changes nothing', () => {
    const id = P().createPattern({ stitchId: 'twill22', name: 'A' });
    P().setRow(id, 3);
    P().setTwining(id, false);
    expect(at(id)).toEqual(['weave', null, 3]);
    expect(get(id).twining.enabled).toBe(false);
    const before = P().projects;
    P().setTwining(id, false);
    expect(P().projects).toBe(before);
  });

  it('works for picture projects too', () => {
    const id = P().createPicture({ twining: false });
    P().setTwining(id, true);
    expect(at(id)).toEqual(['start', 1, 1]);
  });
});

describe('picture projects: the finish twining comes after the last row', () => {
  const H = 4;
  it('row H → end 1 → end 2 → done at H + 1, and back again', () => {
    const id = P().createPicture();
    P().nextRow(id, H + 1);
    P().nextRow(id, H + 1);
    expect(at(id)).toEqual(['weave', null, 1]);
    for (let r = 1; r < H; r++) P().nextRow(id, H + 1);
    expect(at(id)).toEqual(['weave', null, H]);
    P().nextRow(id, H + 1);
    expect(at(id)).toEqual(['end', 1, H]);
    P().nextRow(id, H + 1);
    expect(at(id)).toEqual(['end', 2, H]);
    P().nextRow(id, H + 1);
    expect(at(id)).toEqual(['done', null, H + 1]);
    const before = P().projects;
    P().nextRow(id, H + 1);
    expect(P().projects).toBe(before);

    P().prevRow(id);
    expect(at(id)).toEqual(['end', 2, H]);
    P().prevRow(id);
    P().prevRow(id);
    expect(at(id)).toEqual(['weave', null, H]);
  });

  it('without twining the last row goes straight to H + 1, as before', () => {
    const id = P().createPicture({ twining: false, row: H });
    P().nextRow(id, H + 1);
    expect(at(id)).toEqual(['weave', null, H + 1]);
    P().prevRow(id);
    expect(at(id)).toEqual(['weave', null, H]);
  });

  it('off during the finish twining lands on done at H + 1', () => {
    const id = P().createPicture({ row: H });
    P().nextRow(id, H + 1);
    P().setTwining(id, false);
    expect(at(id)).toEqual(['done', null, H + 1]);
  });

  it('finish and resume are for pattern projects only', () => {
    const id = P().createPicture({ row: 2 });
    const before = P().projects;
    P().finish(id);
    P().resume(id);
    expect(P().projects).toBe(before);
  });

  it('a new picture leaves the finish and starts from row 1', () => {
    const id = P().createPicture({ imageUri: 'a', row: H });
    P().nextRow(id, H + 1);
    P().updatePicture(id, { imageUri: 'b' });
    expect(at(id)).toEqual(['weave', null, 1]);
  });

  it('clampPictureRow follows the last row in the finish phases', () => {
    const id = P().createPicture({ row: 6 });
    P().nextRow(id, 7);
    expect(at(id)).toEqual(['end', 1, 6]);
    P().clampPictureRow(id, 6);
    expect(at(id)).toEqual(['end', 1, 6]);
    P().clampPictureRow(id, 5); // shorter: still finishing, on the new last row
    expect(at(id)).toEqual(['end', 1, 5]);
    P().clampPictureRow(id, 9); // taller: rows left to weave
    expect(at(id)).toEqual(['weave', null, 5]);

    const b = P().createPicture({ row: 4 });
    P().nextRow(b, 5);
    P().nextRow(b, 5);
    P().nextRow(b, 5);
    expect(at(b)).toEqual(['done', null, 5]);
    P().clampPictureRow(b, 3);
    expect(at(b)).toEqual(['done', null, 4]);
    P().clampPictureRow(b, 10);
    expect(at(b)).toEqual(['weave', null, 4]);
  });
});

describe('saved state', () => {
  it('v2 → v3 gives every existing project twining off, mid-weave, without touching order or updatedAt', async () => {
    const pattern = { id: 'a', kind: 'pattern', name: 'A', warps: 24, row: 12, stitchId: 'twill22', setup: { start: 0, mirror: false, side: 'left' }, colors: ['#9BD8A9', '#41413F'], createdAt: 1, updatedAt: 30 };
    const pic = { id: 'b', kind: 'picture', name: 'Picture 1', warps: 24, row: 1, imageUri: null, imageW: 0, imageH: 0, rows: 0, k: 4, tidy: true, weave: 'twill22', createdAt: 1, updatedAt: 50 };
    await AsyncStorage.setItem(PROJECTS_KEY, JSON.stringify({ version: 2, state: { projects: { a: pattern, b: pic }, order: ['a', 'b'], lastOpenedId: 'a' } }));
    await rehydrateStores();
    expect(get('a').twining).toEqual(OFF);
    expect(get('b').twining).toEqual(OFF);
    expect(get('a').row).toBe(12);
    expect(get('b').row).toBe(1);
    expect(P().order).toEqual(['a', 'b']);
    expect(get('a').updatedAt).toBe(30);
    expect(get('b').updatedAt).toBe(50);
    await flush();
    const saved = JSON.parse((await AsyncStorage.getItem(PROJECTS_KEY))!);
    expect(saved.version).toBe(PROJECTS_VERSION);
    expect(PROJECTS_VERSION).toBe(5);
    expect(saved.state.projects.a.twining).toEqual(OFF);
  });

  it('keeps the phase across a reload', async () => {
    const id = P().createPattern({ stitchId: 'twill22', name: 'A' });
    P().setRow(id, 5);
    P().finish(id);
    P().nextRow(id);
    await flush();
    const stored = (await AsyncStorage.getItem(PROJECTS_KEY))!;
    await resetStoresForTests();
    await flush();
    await AsyncStorage.setItem(PROJECTS_KEY, stored);
    await rehydrateStores();
    expect(at(id)).toEqual(['end', 2, 5]);
  });

  it('repairs damaged twining', async () => {
    const base = { kind: 'pattern', name: 'A', warps: 24, row: 3, stitchId: 'twill22', createdAt: 1, updatedAt: 2 };
    await AsyncStorage.setItem(
      PROJECTS_KEY,
      JSON.stringify({
        version: 3,
        state: {
          projects: {
            a: { ...base, id: 'a', twining: 'yes' },
            b: { ...base, id: 'b', twining: { enabled: true, phase: 'twirl', row: 7 } },
            c: { ...base, id: 'c', twining: { enabled: false, phase: 'start', row: 2 } },
            d: { ...base, id: 'd', twining: { enabled: false, phase: 'end', row: 2 } },
            e: { ...base, id: 'e', twining: { enabled: true, phase: 'end', row: 2 } },
          },
          order: ['a', 'b', 'c', 'd', 'e'],
          lastOpenedId: null,
        },
      }),
    );
    await rehydrateStores();
    expect(get('a').twining).toEqual(OFF);
    expect(get('b').twining).toEqual({ enabled: true, phase: 'weave', row: 1 });
    expect(get('c').twining).toEqual(OFF);
    expect(get('d').twining).toEqual({ enabled: false, phase: 'done', row: 1 });
    expect(get('e').twining).toEqual({ enabled: true, phase: 'end', row: 2 });
  });
});
