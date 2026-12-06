import { useMemo } from 'react';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';

import { cleanCrop, type CropRect } from '@/engine/picture';
import { DEFAULTS } from '@/engine/types';
import type { PatternSetup, PicWeave } from '@/engine/types';

import { copy } from './copy';
import { setStoreHydrated } from './hydration';
import { useSettings } from './settings';
import { isLegacyDefaultColors } from './legacy';
import { jsonStorage, PROJECTS_KEY } from './storage';
import type { PatternProject, PictureProject, PictureRepeat, PictureSource, Project, Twining, TwiningPhase } from './types';
import {
  clampK,
  clampRow,
  clampRows,
  clampWarps,
  cleanBool,
  cleanColors,
  cleanName,
  cleanRowsPerWarp,
  cleanSetup,
  cleanSize,
  cleanWeave,
  isRecord,
} from './validate';

export const PROJECTS_VERSION = 6;

/** Rows per warp for a new picture project (picture-v3 brief, part A). Saved projects keep theirs. */
export const NEW_ROWS_PER_WARP = 1.5;

/* ---------- File hooks (injected, so the store has no file-system import) ---------- */

export interface ProjectFiles {
  /** Delete a stored picture. Called only when no project uses the uri any more. */
  deleteFile: (uri: string) => void | Promise<void>;
}

let files: ProjectFiles | null = null;

/** Called once at start-up by the layer that owns picture files. Pass null to clear. */
export function configureProjectFiles(next: ProjectFiles | null): void {
  files = next;
}

function deleteFileSafely(uri: string): void {
  if (!files) return;
  try {
    const result = files.deleteFile(uri);
    if (result && typeof result.then === 'function') result.then(undefined, () => {});
  } catch {
    // A file that will not delete must not break the app.
  }
}

/* ---------- Shapes ---------- */

/** What is written to storage. */
export interface ProjectsData {
  projects: Record<string, Project>;
  /** Project ids, most recently updated first. */
  order: string[];
  lastOpenedId: string | null;
}

export interface NewPattern {
  /** Catalog stitch id. The store does not check it against the catalog. */
  stitchId: string;
  /** Usually the stitch name. */
  name: string;
  /** Default: settings.defaultWarps. */
  warps?: number;
  /** Default: start 0, not mirrored, settings.defaultSide. */
  setup?: Partial<PatternSetup>;
  /** Default: settings.defaultColors. */
  colors?: [string, string];
  /** Default 1. Used by the legacy import. */
  row?: number;
  /** Start and finish with twining. Default true (a project already under way should pass false). */
  twining?: boolean;
}

export interface NewPicture {
  /** Default: "Picture N" with the lowest unused N. */
  name?: string;
  /** Default: settings.defaultWarps. */
  warps?: number;
  imageUri?: string | null;
  imageW?: number;
  imageH?: number;
  rows?: number;
  k?: number;
  tidy?: boolean;
  weave?: PicWeave;
  /** Default 1. Used by the legacy import. */
  row?: number;
  /** Start and finish with twining. Default true (a project already under way should pass false). */
  twining?: boolean;
  /** Picture matching. Default 2 (v2). The legacy import passes 1, so an imported weave keeps its grid. */
  algo?: 1 | 2;
  crop?: CropRect | null;
  /** Default `NEW_ROWS_PER_WARP` (1.5). */
  rowsPerWarp?: number;
  /** Default 'picture'. */
  source?: PictureSource;
  /** Default 'auto'. */
  repeat?: PictureRepeat;
}

export interface PatternPatch {
  stitchId?: string;
  name?: string;
  warps?: number;
  setup?: Partial<PatternSetup>;
  colors?: [string, string];
}

export interface PicturePatch {
  name?: string;
  warps?: number;
  imageUri?: string | null;
  imageW?: number;
  imageH?: number;
  rows?: number;
  k?: number;
  tidy?: boolean;
  weave?: PicWeave;
  /** Switching to 2 ("Use it") starts again from row 1. */
  algo?: 1 | 2;
  /** null = the whole picture. */
  crop?: CropRect | null;
  weaveAnyway?: boolean;
  /** Row density. Like warps and rows, it keeps the row (clamped when the picture gets shorter). */
  rowsPerWarp?: number;
  /** A new picture goes back to 'picture' unless the same patch says otherwise. */
  source?: PictureSource;
  /** Weave every repeat the same. A new picture goes back to 'auto' unless the same patch says otherwise. */
  repeat?: PictureRepeat;
}

export interface ProjectsState extends ProjectsData {
  createPattern: (input: NewPattern) => string;
  createPicture: (input?: NewPicture) => string;
  /** Changing stitchId resets start to 0 and row to 1; changing start resets row to 1. */
  updatePattern: (id: string, patch: PatternPatch) => void;
  /**
   * A new imageUri resets rows to 0 (auto), crop to none, weaveAnyway to false, source to
   * 'picture' and row to 1, and deletes the old file if unused. A new algo also goes back to
   * row 1. Row density, like warps and rows, keeps the row (the grid clamps it).
   */
  updatePicture: (id: string, patch: PicturePatch) => void;
  rename: (id: string, name: string) => void;
  /** Returns the new id, or null when `id` does not exist. A picture copy shares the image file. */
  duplicate: (id: string) => string | null;
  remove: (id: string) => void;
  /** Jump to a pattern (or picture) row: always lands in the `weave` phase. */
  setRow: (id: string, row: number, maxRow?: number) => void;
  /**
   * Row done. Walks start twining 1 → 2 → row 1 … and, for pictures (pass `maxRow` = H + 1),
   * row H → finish twining 1 → 2 → done (row H + 1). Without twining, row H → H + 1 as before.
   */
  nextRow: (id: string, maxRow?: number) => void;
  /** Back: the same walk in reverse. Row 1 goes back into the start twining when it is on. */
  prevRow: (id: string) => void;
  /**
   * Turn twining on or off. On at row 1 before anything is woven moves to the start twining;
   * on later only affects the finish. Off during the start twining jumps to row 1; off during
   * the finish twining jumps to done.
   */
  setTwining: (id: string, enabled: boolean) => void;
  /** Pattern projects: finish weaving. To the finish twining, or straight to done without it. */
  finish: (id: string) => void;
  /** Back to the pattern from the finish twining or done, at the last pattern row. */
  resume: (id: string) => void;
  /** Sets lastOpenedId and moves the project to the front. */
  open: (id: string) => void;
  /** Section 6 item 16: when the picture gets shorter, pull row back to H + 1 (finished). */
  clampPictureRow: (id: string, H: number) => void;
}

/* ---------- Helpers ---------- */

function newId(taken: Record<string, unknown>): string {
  let id: string;
  do {
    id = `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  } while (id in taken);
  return id;
}

/**
 * Store `project` with a fresh updatedAt and move it to the front of the order. A new project
 * passes its creation time as `at`, so createdAt and updatedAt are the same instant even when
 * the clock ticks between building the project and storing it.
 */
function commit(s: ProjectsData, project: Project, at: number = Date.now()): Pick<ProjectsData, 'projects' | 'order'> {
  return {
    projects: { ...s.projects, [project.id]: { ...project, updatedAt: at } },
    order: [project.id, ...s.order.filter((id) => id !== project.id)],
  };
}

function uriInUse(projects: Record<string, Project>, uri: string): boolean {
  return Object.values(projects).some((p) => p.kind === 'picture' && p.imageUri === uri);
}

function nextPictureName(projects: Record<string, Project>): string {
  const names = new Set(Object.values(projects).map((p) => p.name));
  let n = 1;
  while (names.has(copy.pictureName(n))) n++;
  return copy.pictureName(n);
}

function cleanAlgo(v: unknown, fallback: 1 | 2): 1 | 2 {
  return v === 1 || v === 2 ? v : fallback;
}

/** A crop from a patch: undefined keeps `fallback`, null or anything unusable clears it. */
function patchCrop(v: unknown, fallback: CropRect | null): CropRect | null {
  if (v === undefined) return fallback;
  return isRecord(v) ? cleanCrop(v as unknown as CropRect) : null;
}

function cleanSource(v: unknown, fallback: PictureSource): PictureSource {
  return v === 'picture' || v === 'weaving' ? v : fallback;
}

function cleanRepeat(v: unknown, fallback: PictureRepeat): PictureRepeat {
  return v === 'auto' || v === 'off' ? v : fallback;
}

function cleanUri(v: unknown, fallback: string | null): string | null {
  if (v === null) return null;
  return typeof v === 'string' && v !== '' ? v : fallback;
}

/* ---------- Twining ---------- */

const PHASES: readonly TwiningPhase[] = ['start', 'weave', 'end', 'done'];

/** What an existing project gets: off, mid-weave. */
export const TWINING_OFF: Twining = { enabled: false, phase: 'weave', row: 1 };

/** A new project: on and at the first twining row when nothing is woven yet. */
function newTwining(enabled: boolean, row: number): Twining {
  return enabled && row === 1 ? { enabled, phase: 'start', row: 1 } : { enabled, phase: 'weave', row: 1 };
}

/** Validate saved twining. Without twining there is no start or end phase. */
export function cleanTwining(v: unknown, fallback: Twining = TWINING_OFF): Twining {
  if (!isRecord(v)) return { ...fallback };
  const enabled = cleanBool(v.enabled, fallback.enabled);
  let phase = PHASES.includes(v.phase as TwiningPhase) ? (v.phase as TwiningPhase) : fallback.phase;
  if (!enabled && phase === 'start') phase = 'weave';
  if (!enabled && phase === 'end') phase = 'done';
  const row: 1 | 2 = v.row === 2 ? 2 : 1;
  return { enabled, phase, row: phase === 'start' || phase === 'end' ? row : 1 };
}

const tw = (p: Project, phase: TwiningPhase, row: 1 | 2 = 1): Twining => ({ ...p.twining, phase, row });

/** After a reset to row 1 (new stitch, start row or picture): out of the finish, back to the pattern. */
function resetTwining(p: Project): Twining {
  return p.twining.phase === 'end' || p.twining.phase === 'done' ? tw(p, 'weave') : p.twining;
}

/** Row done, phase by phase. `maxRow` (pictures: H + 1) marks the last row. Returns null for no change. */
function stepNext(p: Project, maxRow?: number): Project | null {
  const t = p.twining;
  switch (t.phase) {
    case 'start':
      return t.row === 1 ? { ...p, twining: tw(p, 'start', 2) } : { ...p, twining: tw(p, 'weave') };
    case 'end':
      if (t.row === 1) return { ...p, twining: tw(p, 'end', 2) };
      // Pictures land on H + 1, which means finished; a pattern keeps its last row.
      return { ...p, twining: tw(p, 'done'), row: p.kind === 'picture' ? p.row + 1 : p.row };
    case 'done':
      return null;
    case 'weave': {
      // The last row of a picture (H, with maxRow = H + 1) goes on to the finish twining.
      if (t.enabled && maxRow !== undefined && Number.isFinite(maxRow) && p.row === Math.floor(maxRow) - 1) {
        return { ...p, twining: tw(p, 'end', 1) };
      }
      const row = clampRow(p.row + 1, maxRow);
      return row === p.row ? null : { ...p, row };
    }
  }
}

/** Back, phase by phase. Returns null for no change. */
function stepPrev(p: Project): Project | null {
  const t = p.twining;
  switch (t.phase) {
    case 'start':
      return t.row === 2 ? { ...p, twining: tw(p, 'start', 1) } : null;
    case 'end':
      return t.row === 2 ? { ...p, twining: tw(p, 'end', 1) } : { ...p, twining: tw(p, 'weave') };
    case 'done':
      if (t.enabled) return { ...p, twining: tw(p, 'end', 2), row: p.kind === 'picture' ? clampRow(p.row - 1) : p.row };
      return { ...p, twining: tw(p, 'weave') };
    case 'weave': {
      if (p.row <= 1) return t.enabled ? { ...p, twining: tw(p, 'start', 2) } : null;
      return { ...p, row: clampRow(p.row - 1) };
    }
  }
}

/* ---------- Reading saved state ---------- */

function sanitizeProject(raw: unknown): Project | null {
  if (!isRecord(raw) || typeof raw.id !== 'string' || raw.id === '') return null;
  const now = Date.now();
  const createdAt = typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt) ? raw.createdAt : now;
  const base = {
    id: raw.id,
    warps: clampWarps(raw.warps),
    createdAt,
    updatedAt: typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) ? raw.updatedAt : createdAt,
    row: clampRow(raw.row),
    twining: cleanTwining(raw.twining),
  };
  if (raw.kind === 'pattern') {
    return {
      ...base,
      kind: 'pattern',
      name: cleanName(raw.name, copy.patternFallbackName),
      stitchId: typeof raw.stitchId === 'string' && raw.stitchId !== '' ? raw.stitchId : DEFAULTS.stitchId,
      setup: cleanSetup(raw.setup),
      colors: cleanColors(raw.colors),
    };
  }
  if (raw.kind === 'picture') {
    return {
      ...base,
      kind: 'picture',
      name: cleanName(raw.name, copy.pictureName(1)),
      imageUri: cleanUri(raw.imageUri, null),
      imageW: cleanSize(raw.imageW),
      imageH: cleanSize(raw.imageH),
      rows: clampRows(raw.rows),
      k: clampK(raw.k),
      tidy: cleanBool(raw.tidy, DEFAULTS.tidy),
      weave: cleanWeave(raw.weave),
      algo: cleanAlgo(raw.algo, 1),
      crop: cleanCrop(isRecord(raw.crop) ? (raw.crop as unknown as CropRect) : null),
      weaveAnyway: cleanBool(raw.weaveAnyway, false),
      rowsPerWarp: cleanRowsPerWarp(raw.rowsPerWarp, 1),
      source: cleanSource(raw.source, 'picture'),
      repeat: cleanRepeat(raw.repeat, 'off'),
    };
  }
  return null;
}

/** Validate saved state: drops broken projects, clamps every field, repairs the order. */
export function sanitizeProjects(raw: unknown): ProjectsData {
  const r = isRecord(raw) ? raw : {};
  const projects: Record<string, Project> = {};
  if (isRecord(r.projects)) {
    for (const value of Object.values(r.projects)) {
      const p = sanitizeProject(value);
      if (p) projects[p.id] = p;
    }
  }
  const order: string[] = [];
  if (Array.isArray(r.order)) {
    for (const id of r.order) {
      if (typeof id === 'string' && id in projects && !order.includes(id)) order.push(id);
    }
  }
  const missing = Object.values(projects)
    .filter((p) => !order.includes(p.id))
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .map((p) => p.id);
  order.push(...missing);
  const lastOpenedId = typeof r.lastOpenedId === 'string' && r.lastOpenedId in projects ? r.lastOpenedId : null;
  return { projects, order, lastOpenedId };
}

/**
 * Reshape older saved state into the current shape. Validation happens in `merge`.
 * v0 (pre-release builds) kept projects as an array and had no `order`.
 * v1 → v2: the default yarn colours changed. A pattern project still on the untouched old
 * default pair (exactly, in order, any case) gets the new default; any other pair was chosen
 * and stays. Picture projects, `updatedAt` and the order are not touched.
 * v2 → v3: twining. Every existing project is already being woven, so it gets twining off,
 * in the `weave` phase.
 * v3 → v4: picture matching v2. Existing picture projects keep the old matching (`algo: 1`),
 * so their grid does not change mid-weave, with no crop.
 * v4 → v5: row density and photos of weavings. Existing picture projects keep square cells
 * (`rowsPerWarp: 1`), so their grid does not change mid-weave, and are plain pictures.
 * v5 → v6: repeating patterns. Existing picture projects read each cell on their own
 * (`repeat: 'off'`), so their grid does not change mid-weave.
 */
export function migrateProjects(persisted: unknown, version: number): ProjectsData {
  const state: Record<string, unknown> = isRecord(persisted) ? { ...persisted } : {};
  if (version < 1 && Array.isArray(state.projects)) {
    const byId: Record<string, unknown> = {};
    for (const p of state.projects) {
      if (isRecord(p) && typeof p.id === 'string') byId[p.id] = p;
    }
    state.projects = byId;
    delete state.order;
  }
  if (version < 2 && isRecord(state.projects)) {
    const projects: Record<string, unknown> = { ...state.projects };
    for (const [id, p] of Object.entries(projects)) {
      if (isRecord(p) && p.kind === 'pattern' && isLegacyDefaultColors(p.colors)) {
        projects[id] = { ...p, colors: [DEFAULTS.colors[0], DEFAULTS.colors[1]] };
      }
    }
    state.projects = projects;
  }
  if (version < 3 && isRecord(state.projects)) {
    const projects: Record<string, unknown> = { ...state.projects };
    for (const [id, p] of Object.entries(projects)) {
      if (isRecord(p)) projects[id] = { ...p, twining: { ...TWINING_OFF } };
    }
    state.projects = projects;
  }
  if (version < 4 && isRecord(state.projects)) {
    const projects: Record<string, unknown> = { ...state.projects };
    for (const [id, p] of Object.entries(projects)) {
      if (isRecord(p) && p.kind === 'picture') projects[id] = { ...p, algo: 1, crop: null, weaveAnyway: false };
    }
    state.projects = projects;
  }
  if (version < 5 && isRecord(state.projects)) {
    const projects: Record<string, unknown> = { ...state.projects };
    for (const [id, p] of Object.entries(projects)) {
      if (isRecord(p) && p.kind === 'picture') projects[id] = { ...p, rowsPerWarp: 1, source: 'picture' };
    }
    state.projects = projects;
  }
  if (version < 6 && isRecord(state.projects)) {
    const projects: Record<string, unknown> = { ...state.projects };
    for (const [id, p] of Object.entries(projects)) {
      if (isRecord(p) && p.kind === 'picture') projects[id] = { ...p, repeat: 'off' };
    }
    state.projects = projects;
  }
  return state as unknown as ProjectsData;
}

export const INITIAL_PROJECTS: ProjectsData = { projects: {}, order: [], lastOpenedId: null };

/* ---------- Store ---------- */

export const useProjects = create<ProjectsState>()(
  persist(
    (set, get) => {
      /** Apply `fn` to one project; returning null (or the same object) changes nothing. */
      const edit = (id: string, fn: (p: Project) => Project | null): void => {
        set((s) => {
          const current = s.projects[id];
          if (!current) return s;
          const next = fn(current);
          return next && next !== current ? commit(s, next) : s;
        });
      };

      const step = (id: string, fn: (p: Project) => Project | null): void => edit(id, fn);

      return {
        ...INITIAL_PROJECTS,

        createPattern: (input) => {
          const settings = useSettings.getState();
          const id = newId(get().projects);
          const now = Date.now();
          const project: PatternProject = {
            id,
            kind: 'pattern',
            name: cleanName(input.name, copy.patternFallbackName),
            warps: clampWarps(input.warps, settings.defaultWarps),
            createdAt: now,
            updatedAt: now,
            row: clampRow(input.row),
            twining: newTwining(input.twining ?? true, clampRow(input.row)),
            stitchId: typeof input.stitchId === 'string' && input.stitchId !== '' ? input.stitchId : DEFAULTS.stitchId,
            setup: cleanSetup(input.setup, { ...DEFAULTS.setup, side: settings.defaultSide }),
            colors: cleanColors(input.colors, settings.defaultColors),
          };
          set((s) => commit(s, project, now));
          return id;
        },

        createPicture: (input = {}) => {
          const settings = useSettings.getState();
          const id = newId(get().projects);
          const now = Date.now();
          const project: PictureProject = {
            id,
            kind: 'picture',
            name: cleanName(input.name, nextPictureName(get().projects)),
            warps: clampWarps(input.warps, settings.defaultWarps),
            createdAt: now,
            updatedAt: now,
            row: clampRow(input.row),
            twining: newTwining(input.twining ?? true, clampRow(input.row)),
            imageUri: cleanUri(input.imageUri, null),
            imageW: cleanSize(input.imageW),
            imageH: cleanSize(input.imageH),
            rows: clampRows(input.rows),
            k: clampK(input.k),
            tidy: cleanBool(input.tidy, DEFAULTS.tidy),
            weave: cleanWeave(input.weave),
            algo: cleanAlgo(input.algo, 2),
            crop: patchCrop(input.crop, null),
            weaveAnyway: false,
            rowsPerWarp: cleanRowsPerWarp(input.rowsPerWarp, NEW_ROWS_PER_WARP),
            source: cleanSource(input.source, 'picture'),
            repeat: cleanRepeat(input.repeat, 'auto'),
          };
          set((s) => commit(s, project, now));
          return id;
        },

        updatePattern: (id, patch) =>
          edit(id, (p) => {
            if (p.kind !== 'pattern') return null;
            const stitchId = typeof patch.stitchId === 'string' && patch.stitchId !== '' ? patch.stitchId : p.stitchId;
            const stitchChanged = stitchId !== p.stitchId;
            // A new stitch starts again from its first row, unless this patch says otherwise.
            const setup = cleanSetup(patch.setup, stitchChanged ? { ...p.setup, start: 0 } : p.setup);
            const startChanged = setup.start !== p.setup.start;
            return {
              ...p,
              stitchId,
              setup,
              name: cleanName(patch.name, p.name),
              warps: clampWarps(patch.warps, p.warps),
              colors: cleanColors(patch.colors, p.colors),
              row: stitchChanged || startChanged ? 1 : p.row,
              twining: stitchChanged || startChanged ? resetTwining(p) : p.twining,
            };
          }),

        updatePicture: (id, patch) => {
          const before = get().projects[id];
          if (!before || before.kind !== 'picture') return;
          edit(id, (p) => {
            if (p.kind !== 'picture') return null;
            const imageUri = cleanUri(patch.imageUri, p.imageUri);
            const imageChanged = imageUri !== p.imageUri;
            const algo = cleanAlgo(patch.algo, p.algo);
            const restart = imageChanged || algo !== p.algo;
            return {
              ...p,
              imageUri,
              name: cleanName(patch.name, p.name),
              warps: clampWarps(patch.warps, p.warps),
              imageW: cleanSize(patch.imageW, p.imageW),
              imageH: cleanSize(patch.imageH, p.imageH),
              // A new picture goes back to auto rows, unless this patch says otherwise.
              rows: clampRows(patch.rows, imageChanged ? 0 : p.rows),
              k: clampK(patch.k, p.k),
              tidy: cleanBool(patch.tidy, p.tidy),
              weave: cleanWeave(patch.weave, p.weave),
              algo,
              // A new picture starts uncropped, unless this patch says otherwise.
              crop: patchCrop(patch.crop, imageChanged ? null : p.crop),
              weaveAnyway: cleanBool(patch.weaveAnyway, imageChanged ? false : p.weaveAnyway),
              rowsPerWarp: cleanRowsPerWarp(patch.rowsPerWarp, p.rowsPerWarp),
              source: cleanSource(patch.source, imageChanged ? 'picture' : p.source),
              repeat: cleanRepeat(patch.repeat, imageChanged ? 'auto' : p.repeat),
              row: restart ? 1 : p.row,
              twining: restart ? resetTwining(p) : p.twining,
            };
          });
          const old = before.imageUri;
          if (old && !uriInUse(get().projects, old)) deleteFileSafely(old);
        },

        rename: (id, name) =>
          edit(id, (p) => {
            const next = cleanName(name, p.name);
            return next === p.name ? null : { ...p, name: next };
          }),

        duplicate: (id) => {
          const source = get().projects[id];
          if (!source) return null;
          const newProjectId = newId(get().projects);
          const now = Date.now();
          const dupe: Project = {
            ...source,
            ...(source.kind === 'pattern' ? { setup: { ...source.setup }, colors: [...source.colors] as [string, string] } : {}),
            ...(source.kind === 'picture' ? { crop: source.crop ? { ...source.crop } : null } : {}),
            twining: { ...source.twining },
            id: newProjectId,
            name: cleanName(copy.copyName(source.name), source.name),
            createdAt: now,
            updatedAt: now,
          };
          set((s) => commit(s, dupe, now));
          return newProjectId;
        },

        remove: (id) => {
          const target = get().projects[id];
          if (!target) return;
          set((s) => {
            const projects = { ...s.projects };
            delete projects[id];
            return {
              projects,
              order: s.order.filter((x) => x !== id),
              lastOpenedId: s.lastOpenedId === id ? null : s.lastOpenedId,
            };
          });
          if (target.kind === 'picture' && target.imageUri && !uriInUse(get().projects, target.imageUri)) {
            deleteFileSafely(target.imageUri);
          }
        },

        setRow: (id, row, maxRow) =>
          step(id, (p) => {
            const next = clampRow(row, maxRow, p.row);
            const inWeave = p.twining.phase === 'weave';
            if (next === p.row && inWeave) return null;
            return { ...p, row: next, twining: inWeave ? p.twining : tw(p, 'weave') };
          }),
        nextRow: (id, maxRow) => step(id, (p) => stepNext(p, maxRow)),
        prevRow: (id) => step(id, stepPrev),

        setTwining: (id, enabled) =>
          step(id, (p) => {
            const on = enabled === true;
            if (on === p.twining.enabled) return null;
            const { phase } = p.twining;
            if (on) {
              // Nothing woven yet: start with the twining. Later, only the finish changes.
              return { ...p, twining: phase === 'weave' && p.row === 1 ? { enabled: true, phase: 'start', row: 1 } : { ...p.twining, enabled: true } };
            }
            if (phase === 'start') return { ...p, row: 1, twining: { enabled: false, phase: 'weave', row: 1 } };
            if (phase === 'end') {
              return { ...p, row: p.kind === 'picture' ? p.row + 1 : p.row, twining: { enabled: false, phase: 'done', row: 1 } };
            }
            return { ...p, twining: { ...p.twining, enabled: false, row: 1 } };
          }),

        finish: (id) =>
          step(id, (p) => {
            if (p.kind !== 'pattern' || p.twining.phase !== 'weave') return null;
            return { ...p, twining: p.twining.enabled ? tw(p, 'end', 1) : tw(p, 'done') };
          }),

        resume: (id) =>
          step(id, (p) => {
            if (p.kind !== 'pattern' || (p.twining.phase !== 'end' && p.twining.phase !== 'done')) return null;
            return { ...p, twining: tw(p, 'weave') };
          }),

        open: (id) =>
          set((s) => {
            const p = s.projects[id];
            return p ? { ...commit(s, p), lastOpenedId: id } : s;
          }),

        clampPictureRow: (id, rawH) =>
          step(id, (p) => {
            if (p.kind !== 'picture' || !Number.isFinite(rawH) || rawH < 0) return null;
            const H = Math.floor(rawH);
            const { phase } = p.twining;
            // The finish twining sits on row H, and done (after it) on H + 1. If the picture grew
            // there are rows left to weave again; if it shrank, follow the new last row.
            if (phase === 'end') {
              if (p.row === H) return null;
              return p.row < H ? { ...p, twining: tw(p, 'weave') } : { ...p, row: Math.max(1, H) };
            }
            if (phase === 'done') {
              if (p.row === H + 1) return null;
              return p.row <= H ? { ...p, twining: tw(p, 'weave') } : { ...p, row: H + 1 };
            }
            const row = Math.min(p.row, H + 1);
            return row === p.row ? null : { ...p, row };
          }),
      };
    },
    {
      name: PROJECTS_KEY,
      version: PROJECTS_VERSION,
      storage: jsonStorage<ProjectsData>(),
      partialize: (s) => ({ projects: s.projects, order: s.order, lastOpenedId: s.lastOpenedId }),
      migrate: migrateProjects,
      merge: (persisted, current) =>
        persisted === undefined ? current : { ...current, ...sanitizeProjects(persisted) },
      onRehydrateStorage: () => {
        setStoreHydrated('projects', false);
        return () => setStoreHydrated('projects', true);
      },
    },
  ),
);

/* ---------- Selectors ---------- */

/** All projects, most recently updated first. Stable between unrelated renders. */
export function useProjectList(): Project[] {
  const projects = useProjects((s) => s.projects);
  const order = useProjects((s) => s.order);
  return useMemo(() => order.map((id) => projects[id]).filter((p): p is Project => !!p), [projects, order]);
}

/** One project, or undefined when it does not exist (deleted, or a stale URL). */
export function useProject(id: string | null | undefined): Project | undefined {
  return useProjects((s) => (id ? s.projects[id] : undefined));
}
