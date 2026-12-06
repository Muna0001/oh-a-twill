import { act, fireEvent, render, screen } from '@testing-library/react-native';

import type { PaletteColor, PictureAnalysis } from '@/engine';
import type { BuildPictureParams, BuiltPicture, SuggestedCrop } from '@/media';
import { resetStoresForTests, useProjects, useSettings, type NewPicture, type PictureProject } from '@/store';

import { pictureCopy } from './copy';
import { PictureGuide } from './PictureGuide';
import { REBUILD_DELAY_MS } from './usePictureGrid';

jest.mock('expo-router', () => ({
  router: { back: jest.fn(), replace: jest.fn(), push: jest.fn(), canGoBack: jest.fn(() => false) },
  useIsFocused: () => true,
}));

jest.mock('@/media', () => {
  const { copy, messageFor } = jest.requireActual('@/media/copy');
  const { PictureError } = jest.requireActual('@/media/errors');
  return {
    copy,
    messageFor,
    PictureError,
    buildPicture: jest.fn(),
    pickPicture: jest.fn(),
    importPictureFile: jest.fn(),
    suggestWeavingCrop: jest.fn(),
    thumbnailSource: jest.fn((uri: string) => Promise.resolve(`thumb:${uri}`)),
  };
});

// The haptic and the ← / → handlers, to check that only the Row done tap plays the haptic.
const mockHaptic = jest.fn();
const mockKeys: { next?: () => void } = {};
jest.mock('@/platform', () => ({
  ...jest.requireActual('@/platform'),
  tapHaptic: () => mockHaptic(),
  useRowKeys: (_prev: () => void, next: () => void) => {
    mockKeys.next = next;
  },
}));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const media = require('@/media') as {
  buildPicture: jest.Mock<Promise<BuiltPicture>, [BuildPictureParams]>;
  pickPicture: jest.Mock;
  suggestWeavingCrop: jest.Mock<Promise<SuggestedCrop>, [string, number, number]>;
  PictureError: new (code: string) => Error;
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { router } = require('expo-router') as { router: { replace: jest.Mock } };

const palette: PaletteColor[] = [
  { rgb: [255, 255, 255], hex: '#ffffff', name: 'White', count: 10 },
  { rgb: [0, 0, 128], hex: '#000080', name: 'Dark blue', count: 6 },
];

/**
 * 4 warps wide, H rows. Top row first: plain white rows, then 0111, then 1110 at the bottom.
 * Row 1 (the bottom) has Dark blue on warps 1–3 and White on warp 4.
 */
function fixture(H: number): BuiltPicture {
  const rows: number[][] = [];
  for (let y = 0; y < H - 2; y++) rows.push([0, 0, 0, 0]);
  rows.push([0, 1, 1, 1], [1, 1, 1, 0]);
  return { W: 4, H, grid: Uint8Array.from(rows.flat()), palette, autoH: 4, analysis: null };
}

const hidden = { includeHiddenElements: true };

const NO_THREADS = { warps: null, rows: null, rowsPerWarp: null, rowsPerWarpRaw: null, pitchX: null, pitchY: null, confidence: 0 };
const NO_SUGGESTION: SuggestedCrop = { crop: null, confidence: 0, threads: NO_THREADS };

function project(id: string): PictureProject {
  return useProjects.getState().projects[id] as PictureProject;
}

/** A picture project with twining off unless `extra` says otherwise (the twining tests turn it on). */
function seed(extra: Partial<NewPicture> = {}): string {
  return useProjects.getState().createPicture({ name: 'Flower', imageUri: 'pic://1', imageW: 240, imageH: 300, twining: false, ...extra });
}

/** Let the debounce run out and the build promise settle. */
async function settle() {
  await act(async () => {
    jest.advanceTimersByTime(REBUILD_DELAY_MS + 10);
  });
  await act(async () => {
    await Promise.resolve();
  });
}

beforeEach(async () => {
  jest.useFakeTimers();
  await resetStoresForTests();
  media.buildPicture.mockReset();
  media.buildPicture.mockImplementation((p) => Promise.resolve(fixture(p.rows || 4)));
  media.pickPicture.mockReset();
  media.suggestWeavingCrop.mockReset();
  media.suggestWeavingCrop.mockResolvedValue(NO_SUGGESTION);
  router.replace.mockClear();
});

afterEach(() => {
  jest.useRealTimers();
});

describe('PictureGuide', () => {
  it('shows the add card with a disabled bar when there is no picture', async () => {
    const id = useProjects.getState().createPicture({ name: 'Empty' });
    await render(<PictureGuide projectId={id} />);
    await settle();
    expect(screen.getByText(pictureCopy.addTitle)).toBeTruthy();
    expect(screen.getByText(pictureCopy.addHint)).toBeTruthy();
    expect(screen.getByText(pictureCopy.warpFit(24))).toBeTruthy();
    expect(screen.getByTestId('picture-prev')).toBeDisabled();
    expect(screen.getByTestId('picture-next')).toBeDisabled();
    expect(screen.queryByText('Row 1')).toBeNull();
    expect(media.buildPicture).not.toHaveBeenCalled();
    expect(useProjects.getState().lastOpenedId).toBe(id);
  });

  it('stores the picked picture on the project and builds it', async () => {
    media.pickPicture.mockResolvedValue({ uri: 'pic://new', width: 240, height: 300 });
    const id = useProjects.getState().createPicture({ name: 'New' });
    await render(<PictureGuide projectId={id} />);
    await fireEvent.press(screen.getByText(pictureCopy.choose));
    expect(media.pickPicture).toHaveBeenCalledWith('library');
    // The crop step comes first; nothing is stored until it is answered.
    expect(screen.getByTestId('picture-crop')).toBeTruthy();
    expect(project(id).imageUri).toBeNull();
    await fireEvent.press(screen.getByText(pictureCopy.cropWhole));
    expect(project(id)).toMatchObject({ imageUri: 'pic://new', imageW: 240, imageH: 300, rows: 0, row: 1, crop: null, algo: 2 });
    await settle();
    expect(media.buildPicture).toHaveBeenCalledTimes(1);
    expect(media.buildPicture).toHaveBeenLastCalledWith({ imageUri: 'pic://new', imageW: 240, imageH: 300, warps: 24, rows: 0, k: 4, tidy: true, algo: 2, crop: null, rowsPerWarp: 1.5, source: 'picture', repeat: 'auto' });
    expect(screen.getByText(pictureCopy.size(4, 4, 2))).toBeTruthy();
    expect(screen.getByText('10 squares')).toBeTruthy();
    expect(screen.getByTestId('picture-next')).not.toBeDisabled();
  });

  it('shows the sections of row 1 (the bottom row) and notices a repeated row', async () => {
    const id = seed();
    await render(<PictureGuide projectId={id} />);
    await settle();
    expect(screen.getByTestId('picture-row-card')).toHaveTextContent(/^Row 1of 4/);
    expect(screen.getByTestId('picture-bar')).toHaveTextContent(/Row 1/);
    expect(screen.getByText('2 sections')).toBeTruthy();
    expect(screen.getByTestId('picture-row-sub')).toHaveTextContent(pictureCopy.weaveEach);
    const chips = screen.getAllByTestId('picture-sections-section');
    expect(chips).toHaveLength(2);
    expect(chips[0]).toHaveTextContent('Dark bluewarps 1–3, start over 2');
    expect(chips[1]).toHaveTextContent('Whitewarp 4, start under 1');
    expect(screen.queryByText(pictureCopy.restart)).toBeNull();

    // Row 4 (the top) is the same as row 3.
    await act(async () => useProjects.getState().setRow(id, 4));
    expect(screen.getByText('1 section')).toBeTruthy();
    expect(screen.getByTestId('picture-row-sub')).toHaveTextContent(pictureCopy.same);
    expect(screen.getByText(pictureCopy.restart)).toBeTruthy();
    await fireEvent.press(screen.getByText(pictureCopy.restart));
    expect(project(id).row).toBe(1);
  });

  it('rebuilds for colors, rows, cleanup and warps, but not for the weave', async () => {
    const id = seed();
    await render(<PictureGuide projectId={id} />);
    await settle();
    expect(media.buildPicture).toHaveBeenCalledTimes(1);

    await fireEvent.press(screen.getByLabelText(pictureCopy.moreColors));
    expect(screen.getByText(pictureCopy.updating)).toBeTruthy();
    // The previous grid stays up while the new one builds.
    expect(screen.getByTestId('picture-row-card')).toHaveTextContent(/^Row 1of 4/);
    await settle();
    expect(media.buildPicture).toHaveBeenCalledTimes(2);
    expect(media.buildPicture).toHaveBeenLastCalledWith(expect.objectContaining({ k: 5 }));
    expect(screen.queryByText(pictureCopy.updating)).toBeNull();

    await fireEvent.press(screen.getByLabelText(pictureCopy.weavePlain));
    expect(project(id).weave).toBe('plain');
    expect(screen.getByText(pictureCopy.how('plain'))).toBeTruthy();
    await settle();
    expect(media.buildPicture).toHaveBeenCalledTimes(2);

    await fireEvent.press(screen.getByLabelText(pictureCopy.tidy));
    await settle();
    expect(media.buildPicture).toHaveBeenCalledTimes(3);
    expect(media.buildPicture).toHaveBeenLastCalledWith(expect.objectContaining({ tidy: false }));

    await fireEvent.press(screen.getByLabelText(pictureCopy.moreRows));
    await settle();
    expect(media.buildPicture).toHaveBeenCalledTimes(4);
    expect(media.buildPicture).toHaveBeenLastCalledWith(expect.objectContaining({ rows: 5 }));

    await fireEvent.press(screen.getByLabelText(pictureCopy.moreWarps));
    await settle();
    expect(media.buildPicture).toHaveBeenCalledTimes(5);
    expect(media.buildPicture).toHaveBeenLastCalledWith(expect.objectContaining({ warps: 25 }));
  });

  it('debounces quick changes into one build', async () => {
    const id = seed();
    await render(<PictureGuide projectId={id} />);
    await settle();
    await fireEvent.press(screen.getByLabelText(pictureCopy.moreColors));
    await fireEvent.press(screen.getByLabelText(pictureCopy.moreColors));
    await fireEvent.press(screen.getByLabelText(pictureCopy.moreColors));
    await settle();
    expect(media.buildPicture).toHaveBeenCalledTimes(2);
    expect(media.buildPicture).toHaveBeenLastCalledWith(expect.objectContaining({ k: 7 }));
  });

  it('stops at H + 1 and shows Finished', async () => {
    const id = seed();
    await render(<PictureGuide projectId={id} />);
    await settle();
    expect(screen.getByTestId('picture-prev')).toBeDisabled();
    for (let i = 0; i < 4; i++) await fireEvent.press(screen.getByTestId('picture-next'));
    expect(project(id).row).toBe(5);
    expect(screen.getAllByText(pictureCopy.finished).length).toBeGreaterThan(0);
    expect(screen.getByText(pictureCopy.finishedSub(4))).toBeTruthy();
    expect(screen.getByTestId('picture-next')).toBeDisabled();
    expect(screen.getByTestId('picture-prev')).not.toBeDisabled();
    await fireEvent.press(screen.getByTestId('picture-next'));
    expect(project(id).row).toBe(5);
    await fireEvent.press(screen.getByTestId('picture-prev'));
    expect(project(id).row).toBe(4);
  });

  it('with twining: two start rows, the picture rows, two finish rows, then Finished', async () => {
    const id = seed({ twining: true });
    await render(<PictureGuide projectId={id} />);
    await settle();
    expect(screen.getByTestId('picture-twining-title')).toHaveTextContent('Twining 1 of 2');
    expect(screen.getByTestId('picture-twining-phase')).toHaveTextContent('Start');
    expect(screen.getByTestId('picture-bar')).toHaveTextContent(/Twining 1 of 2/);
    expect(screen.getByTestId('picture-prev')).toBeDisabled();
    await fireEvent.press(screen.getByTestId('picture-next'));
    await fireEvent.press(screen.getByTestId('picture-next'));
    expect(screen.getByTestId('picture-bar')).toHaveTextContent(/Row 1/);
    expect(screen.getByTestId('picture-prev')).not.toBeDisabled();
    for (let i = 0; i < 4; i++) await fireEvent.press(screen.getByTestId('picture-next'));
    expect(project(id)).toMatchObject({ row: 4, twining: { phase: 'end', row: 1 } });
    expect(screen.getByTestId('picture-twining-phase')).toHaveTextContent('Finish');
    await fireEvent.press(screen.getByTestId('picture-next'));
    expect(screen.getByTestId('picture-twining-tip')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('picture-next'));
    expect(project(id)).toMatchObject({ row: 5, twining: { phase: 'done' } });
    expect(screen.getByText(pictureCopy.finishedSub(4))).toBeTruthy();
    expect(screen.getByTestId('picture-next')).toBeDisabled();
    await fireEvent.press(screen.getByTestId('picture-prev'));
    expect(screen.getByTestId('picture-twining-title')).toHaveTextContent('Twining 2 of 2');
  });

  it('turns twining on and off from the picture settings', async () => {
    const id = seed();
    await render(<PictureGuide projectId={id} />);
    await settle();
    const toggle = screen.getByTestId('picture-twining-toggle');
    expect(toggle.props.accessibilityState.checked).toBe(false);
    await fireEvent.press(toggle);
    expect(project(id).twining).toEqual({ enabled: true, phase: 'start', row: 1 });
    expect(screen.getByTestId('picture-twining-title')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('picture-twining-toggle'));
    expect(project(id).twining).toEqual({ enabled: false, phase: 'weave', row: 1 });
    expect(screen.queryByTestId('picture-twining-title')).toBeNull();
  });

  it('plays the haptic on the Row done tap only, and only when the setting is on', async () => {
    mockHaptic.mockClear();
    const id = seed();
    await render(<PictureGuide projectId={id} />);
    await settle();
    await fireEvent.press(screen.getByTestId('picture-next'));
    expect(project(id).row).toBe(2);
    expect(mockHaptic).toHaveBeenCalledTimes(1);
    // Arrow keys move the row without a haptic.
    await act(async () => mockKeys.next!());
    expect(project(id).row).toBe(3);
    expect(mockHaptic).toHaveBeenCalledTimes(1);
    await act(async () => useSettings.getState().set({ haptics: false }));
    await fireEvent.press(screen.getByTestId('picture-next'));
    expect(project(id).row).toBe(4);
    expect(mockHaptic).toHaveBeenCalledTimes(1);
  });

  it('clamps the row when the picture gets shorter', async () => {
    const id = seed({ rows: 8, row: 8 });
    await render(<PictureGuide projectId={id} />);
    await settle();
    expect(project(id).row).toBe(8);
    await act(async () => useProjects.getState().updatePicture(id, { rows: 5 }));
    await settle();
    expect(project(id).row).toBe(6);
    expect(screen.getByText(pictureCopy.finishedSub(5))).toBeTruthy();
  });

  it('jumps to a row from the woven preview', async () => {
    const id = seed();
    await render(<PictureGuide projectId={id} />);
    await settle();
    const cell = screen.getByTestId('picture-preview-mark', hidden).props.style.height as number;
    await fireEvent.press(screen.getByTestId('picture-preview-press', hidden), { nativeEvent: { locationY: cell / 2 } });
    expect(project(id).row).toBe(4);
  });

  it('shows the reference error when the picture cannot be read', async () => {
    media.buildPicture.mockImplementation(() => Promise.reject(new Error('boom')));
    const id = seed();
    await render(<PictureGuide projectId={id} />);
    await settle();
    expect(screen.getByText('That picture couldn’t be read. Try a JPG or PNG.')).toBeTruthy();
    expect(screen.getByText(pictureCopy.addTitle)).toBeTruthy();
    expect(screen.getByTestId('picture-next')).toBeDisabled();
  });

  it('shows the reference error when the file is not a picture', async () => {
    media.pickPicture.mockRejectedValue(new media.PictureError('not-image'));
    const id = useProjects.getState().createPicture({ name: 'New' });
    await render(<PictureGuide projectId={id} />);
    await fireEvent.press(screen.getByText(pictureCopy.choose));
    expect(screen.getByText('That file isn’t a picture. Try a JPG or PNG.')).toBeTruthy();
    expect(project(id).imageUri).toBeNull();
  });

  it('“Match the picture’s shape” goes back to auto rows', async () => {
    const id = seed({ rows: 6 });
    await render(<PictureGuide projectId={id} />);
    await settle();
    expect(screen.getByText(pictureCopy.size(4, 6, 2))).toBeTruthy();
    await fireEvent.press(screen.getByText(pictureCopy.matchShape));
    expect(project(id).rows).toBe(0);
    await settle();
    expect(screen.getByText(pictureCopy.size(4, 4, 2))).toBeTruthy();
    expect(screen.queryByText(pictureCopy.matchShape)).toBeNull();
  });

  it('renders the fallback for a missing or non-picture project', async () => {
    await render(<PictureGuide projectId="nope" />);
    expect(screen.getByText(pictureCopy.missingTitle)).toBeTruthy();
    await fireEvent.press(screen.getByText(pictureCopy.missingAction));
    expect(router.replace).toHaveBeenCalledWith('/projects');

    const patternId = useProjects.getState().createPattern({ stitchId: 'twill22', name: '2/2 twill' });
    await render(<PictureGuide projectId={patternId} />);
    expect(screen.getByText(pictureCopy.missingTitle)).toBeTruthy();
  });
});

describe('PictureGuide: picture matching v2', () => {
  const analysis = (extra: Partial<PictureAnalysis>): PictureAnalysis => ({
    level: 'good',
    score: 0.9,
    recommendedWarps: 24,
    reasons: [],
    lightingCorrected: false,
    mergedColors: 0,
    ...extra,
  });
  const withAnalysis = (a: (p: BuildPictureParams) => PictureAnalysis | null) => {
    media.buildPicture.mockImplementation((p) => Promise.resolve({ ...fixture(p.rows || 4), W: 4, analysis: p.algo === 2 ? a(p) : null }));
  };
  const v2 = (extra: Partial<NewPicture> = {}) => seed({ algo: 2, ...extra });

  it('a good picture: a mint "Looks good" chip, one line, and the row guide', async () => {
    withAnalysis(() => analysis({ reasons: [{ code: 'uneven-light-corrected', range: 0.3 }] }));
    await render(<PictureGuide projectId={v2()} />);
    await settle();
    expect(screen.getByTestId('picture-how')).toBeTruthy();
    expect(screen.getByText(pictureCopy.levelGood)).toBeTruthy();
    expect(screen.getByText(pictureCopy.goodLine(4))).toBeTruthy();
    expect(screen.getByText(pictureCopy.hintLight)).toBeTruthy();
    expect(screen.queryByTestId('picture-use-warps')).toBeNull();
    expect(screen.getByTestId('picture-row-card')).toBeTruthy();
  });

  it('a rough picture: reasons in words, "Use N warps" sets the warps, "Fewer colors" lowers k', async () => {
    withAnalysis((p) =>
      p.warps >= 40
        ? analysis({})
        : analysis({ level: 'rough', score: 0.72, recommendedWarps: 40, reasons: [{ code: 'too-detailed', warps: p.warps, recommendedWarps: 40 }, { code: 'textured-photo', texture: 0.05, contrast: 0.3 }] }),
    );
    const id = v2();
    await render(<PictureGuide projectId={id} />);
    await settle();
    expect(screen.getByText(pictureCopy.levelRough)).toBeTruthy();
    expect(screen.getByText(pictureCopy.reasonTooDetailed(40))).toBeTruthy();
    expect(screen.getByText(pictureCopy.reasonTextured)).toBeTruthy();
    expect(screen.getByTestId('picture-row-card')).toBeTruthy();
    await fireEvent.press(screen.getByText(pictureCopy.fewerColorsAction));
    expect(project(id).k).toBe(3);
    await settle();
    await fireEvent.press(screen.getByText(pictureCopy.useWarps(40)));
    expect(project(id).warps).toBe(40);
    await settle();
    expect(screen.getByText(pictureCopy.levelGood)).toBeTruthy();
  });

  it('a poor picture hides the row guide behind "Weave it anyway", which is remembered', async () => {
    withAnalysis(() => analysis({ level: 'poor', score: 0.4, recommendedWarps: null, reasons: [{ code: 'too-detailed-for-loom', maxWarps: 120 }] }));
    const id = v2();
    await render(<PictureGuide projectId={id} />);
    await settle();
    expect(screen.getByText(pictureCopy.poorTitle)).toBeTruthy();
    expect(screen.getByText(pictureCopy.reasonTooDetailedForLoom)).toBeTruthy();
    expect(screen.queryByTestId('picture-row-card')).toBeNull();
    expect(screen.getByTestId('picture-next')).toBeDisabled();
    expect(screen.getByTestId('picture-preview')).toBeTruthy();
    await fireEvent.press(screen.getByText(pictureCopy.weaveAnyway));
    expect(project(id).weaveAnyway).toBe(true);
    expect(screen.getByTestId('picture-row-card')).toBeTruthy();
    expect(screen.queryByText(pictureCopy.weaveAnyway)).toBeNull();
    expect(screen.getByTestId('picture-next')).not.toBeDisabled();
  });

  it('a picture made before v2 offers better matching: "Keep current" changes nothing, "Use it" starts again', async () => {
    withAnalysis(() => analysis({}));
    const id = seed({ algo: 1 }); // a picture made before v2
    useProjects.getState().setRow(id, 3);
    await render(<PictureGuide projectId={id} />);
    await settle();
    expect(project(id).algo).toBe(1);
    expect(screen.queryByTestId('picture-how')).toBeNull();
    await fireEvent.press(screen.getByText(pictureCopy.offerTry));
    await settle();
    expect(media.buildPicture).toHaveBeenLastCalledWith(expect.objectContaining({ algo: 2 }));
    expect(screen.getByTestId('picture-offer-preview')).toBeTruthy();
    expect(screen.queryByTestId('picture-row-card')).toBeNull();
    await fireEvent.press(screen.getByText(pictureCopy.offerKeep));
    expect(project(id)).toMatchObject({ algo: 1, row: 3 });
    expect(screen.getByTestId('picture-row-card')).toBeTruthy();
    await fireEvent.press(screen.getByText(pictureCopy.offerTry));
    await settle();
    await fireEvent.press(screen.getByText(pictureCopy.offerUse));
    expect(project(id)).toMatchObject({ algo: 2, row: 1 });
    await settle();
    expect(screen.queryByText(pictureCopy.offer)).toBeNull();
    expect(screen.getByTestId('picture-how')).toBeTruthy();
  });

  it('"Crop" next to "Use another" opens the crop step; "Use this area" stores the crop', async () => {
    const id = v2();
    await render(<PictureGuide projectId={id} />);
    await settle();
    await fireEvent.press(screen.getByTestId('picture-crop-open'));
    expect(screen.getByTestId('picture-crop')).toBeTruthy();
    await fireEvent.press(screen.getByText(pictureCopy.cropArea));
    expect(project(id).crop).toEqual({ x: 0.1, y: 0.1, w: 0.8, h: 0.8 });
    await settle();
    expect(media.buildPicture).toHaveBeenLastCalledWith(expect.objectContaining({ crop: { x: 0.1, y: 0.1, w: 0.8, h: 0.8 } }));
    await fireEvent.press(screen.getByTestId('picture-crop-open'));
    await fireEvent.press(screen.getByText(pictureCopy.cropWhole));
    expect(project(id).crop).toBeNull();
  });
});

describe('PictureGuide: picture v3', () => {
  const v2 = (extra: Partial<NewPicture> = {}) => seed({ algo: 2, ...extra });
  const SUGGESTED = { x: 0.2, y: 0.25, w: 0.5, h: 0.4 };
  const counted = { warps: 30, rows: 50, rowsPerWarp: 2, rowsPerWarpRaw: 1.9, pitchX: 16, pitchY: 4, confidence: 0.4 };

  it('row density: new projects start at 1.5; changing it rebuilds with the new density and keeps the row', async () => {
    const id = v2();
    expect(project(id).rowsPerWarp).toBe(1.5);
    await act(async () => useProjects.getState().setRow(id, 3));
    await render(<PictureGuide projectId={id} />);
    await settle();
    expect(media.buildPicture).toHaveBeenLastCalledWith(expect.objectContaining({ rowsPerWarp: 1.5 }));
    await fireEvent.press(screen.getByLabelText(pictureCopy.densityPackedLabel));
    expect(project(id).rowsPerWarp).toBe(2);
    await settle();
    expect(media.buildPicture).toHaveBeenLastCalledWith(expect.objectContaining({ rowsPerWarp: 2 }));
    expect(project(id).row).toBe(3);
    expect(screen.getByText(pictureCopy.densityHint)).toBeTruthy();
  });

  it('the crop step stores "This is a photo of a weaving"', async () => {
    const id = v2();
    await render(<PictureGuide projectId={id} />);
    await settle();
    await fireEvent.press(screen.getByTestId('picture-crop-open'));
    expect(screen.getByText(pictureCopy.weavingHint)).toBeTruthy();
    await fireEvent.press(screen.getByTestId('picture-weaving-toggle'));
    await fireEvent.press(screen.getByText(pictureCopy.cropWhole));
    expect(project(id)).toMatchObject({ crop: null, source: 'weaving' });
    await settle();
    expect(media.buildPicture).toHaveBeenLastCalledWith(expect.objectContaining({ source: 'weaving' }));
  });

  it('offers weaving mode when the picture looks woven, but never turns it on by itself', async () => {
    media.suggestWeavingCrop.mockResolvedValue({ crop: SUGGESTED, confidence: 0.4, threads: counted });
    const id = v2();
    await render(<PictureGuide projectId={id} />);
    await settle();
    await fireEvent.press(screen.getByTestId('picture-crop-open'));
    await act(async () => {
      await Promise.resolve();
    });
    expect(media.suggestWeavingCrop).toHaveBeenCalledWith('pic://1', 240, 300);
    expect(screen.getByText(pictureCopy.weavingOffer)).toBeTruthy();
    // Answered without accepting: still a picture, and the box was not moved.
    await fireEvent.press(screen.getByText(pictureCopy.cropArea));
    expect(project(id)).toMatchObject({ source: 'picture', crop: { x: 0.1, y: 0.1, w: 0.8, h: 0.8 } });
  });

  it('accepting the offer frames the woven area as the starting crop', async () => {
    media.suggestWeavingCrop.mockResolvedValue({ crop: SUGGESTED, confidence: 0.4, threads: counted });
    const id = v2();
    await render(<PictureGuide projectId={id} />);
    await settle();
    await fireEvent.press(screen.getByTestId('picture-crop-open'));
    await act(async () => {
      await Promise.resolve();
    });
    await fireEvent.press(screen.getByTestId('picture-weaving-offer-use'));
    expect(screen.queryByTestId('picture-weaving-offer')).toBeNull();
    expect(screen.getByText(pictureCopy.weavingFramed)).toBeTruthy();
    await fireEvent.press(screen.getByText(pictureCopy.cropArea));
    expect(project(id)).toMatchObject({ source: 'weaving', crop: SUGGESTED });
  });

  it('no offer when the picture does not look woven', async () => {
    media.suggestWeavingCrop.mockResolvedValue({ crop: null, confidence: 0.02, threads: NO_THREADS });
    const id = v2();
    await render(<PictureGuide projectId={id} />);
    await settle();
    await fireEvent.press(screen.getByTestId('picture-crop-open'));
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByTestId('picture-weaving-offer')).toBeNull();
  });

  it('"This looks like about N warps and M rows": "Use these" sets warps, rows and row density', async () => {
    media.buildPicture.mockImplementation((p) => Promise.resolve({ ...fixture(p.rows || 4), threads: counted }));
    const id = v2({ source: 'weaving' });
    await render(<PictureGuide projectId={id} />);
    await settle();
    expect(screen.getByTestId('picture-threads-line')).toHaveTextContent(pictureCopy.threadsLine(30, 50));
    expect(screen.getByText(pictureCopy.threadsNote)).toBeTruthy();
    // Only offered: nothing has changed yet.
    expect(project(id)).toMatchObject({ warps: 24, rows: 0, rowsPerWarp: 1.5 });
    await fireEvent.press(screen.getByText(pictureCopy.useThreads));
    expect(project(id)).toMatchObject({ warps: 30, rows: 50, rowsPerWarp: 2 });
    await settle();
    expect(media.buildPicture).toHaveBeenLastCalledWith(expect.objectContaining({ warps: 30, rows: 50, rowsPerWarp: 2 }));
    expect(screen.queryByTestId('picture-threads')).toBeNull();
  });

  it('"Keep mine" leaves the project as it is and hides the offer', async () => {
    media.buildPicture.mockImplementation((p) => Promise.resolve({ ...fixture(p.rows || 4), threads: counted }));
    const id = v2({ source: 'weaving' });
    await render(<PictureGuide projectId={id} />);
    await settle();
    await fireEvent.press(screen.getByText(pictureCopy.keepMine));
    expect(screen.queryByTestId('picture-threads')).toBeNull();
    expect(project(id)).toMatchObject({ warps: 24, rows: 0, rowsPerWarp: 1.5 });
  });

  it('shows no count in picture mode, or when the count is unsure', async () => {
    media.buildPicture.mockImplementation((p) => Promise.resolve({ ...fixture(p.rows || 4), threads: counted }));
    const id = v2();
    await render(<PictureGuide projectId={id} />);
    await settle();
    expect(screen.queryByTestId('picture-threads')).toBeNull();
    media.buildPicture.mockImplementation((p) => Promise.resolve({ ...fixture(p.rows || 4), threads: NO_THREADS }));
    await act(async () => useProjects.getState().updatePicture(id, { source: 'weaving' }));
    await settle();
    expect(screen.queryByTestId('picture-threads')).toBeNull();
  });
});

describe('PictureGuide: picture v4 (repeating patterns)', () => {
  const found = (on: boolean): NonNullable<BuiltPicture['repeat']> => ({
    on,
    across: 2.05,
    down: 1.8,
    kind: 'centred',
    symmetry: { mirrorX: true, mirrorY: true, rotate180: true },
    confidence: 0.54,
    cells: 12,
    rows: 18,
    whole: true,
    suggestions: [
      { warps: 24, repeats: 2, cells: 12 },
      { warps: 32, repeats: 2, cells: 16 },
      { warps: 40, repeats: 2, cells: 20 },
      { warps: 48, repeats: 2, cells: 24 },
      { warps: 56, repeats: 2, cells: 28 },
    ],
  });
  const withRepeat = () => {
    media.buildPicture.mockImplementation((p) =>
      Promise.resolve({
        // As wide as the project's warps, like a real build.
        W: p.warps,
        H: 4,
        grid: new Uint8Array(p.warps * 4),
        palette,
        autoH: 4,
        analysis: { level: 'good', score: 0.9, recommendedWarps: null, reasons: [], lightingCorrected: false, mergedColors: 0 },
        repeat: found(p.repeat === 'auto'),
      }),
    );
  };

  it('says what it found; the chips set whole repeats (not the current count, at most 3); the switch turns it off', async () => {
    withRepeat();
    const id = seed({ algo: 2, source: 'weaving' });
    expect(project(id).repeat).toBe('auto');
    await render(<PictureGuide projectId={id} />);
    await settle();
    expect(media.buildPicture).toHaveBeenLastCalledWith(expect.objectContaining({ repeat: 'auto', source: 'weaving' }));
    expect(screen.getByTestId('picture-repeat-line')).toHaveTextContent(`${pictureCopy.repeatFound('2', '2')} ${pictureCopy.repeatSame}`);
    expect(screen.getByText(pictureCopy.repeatMirrored)).toBeTruthy();
    expect(screen.queryByTestId('picture-repeat-warps-24')).toBeNull();
    expect(screen.getByText(pictureCopy.repeatUseWarps(32, 2, 16))).toBeTruthy();
    expect(screen.getByTestId('picture-repeat-warps-40')).toBeTruthy();
    expect(screen.getByTestId('picture-repeat-warps-48')).toBeTruthy();
    expect(screen.queryByTestId('picture-repeat-warps-56')).toBeNull();
    await fireEvent.press(screen.getByTestId('picture-repeat-warps-40'));
    expect(project(id).warps).toBe(40);
    await settle();
    expect(media.buildPicture).toHaveBeenLastCalledWith(expect.objectContaining({ warps: 40, repeat: 'auto' }));
    await fireEvent.press(screen.getByTestId('picture-repeat-toggle'));
    expect(project(id).repeat).toBe('off');
    await settle();
    expect(media.buildPicture).toHaveBeenLastCalledWith(expect.objectContaining({ repeat: 'off' }));
    // Off: the finding stays, without the promise, the hint or the chips.
    expect(screen.getByTestId('picture-repeat-line')).toHaveTextContent(pictureCopy.repeatFound('2', '2'));
    expect(screen.queryByText(pictureCopy.repeatSame, { exact: false })).toBeNull();
    expect(screen.queryByTestId('picture-repeat-mirrored')).toBeNull();
    expect(screen.queryByTestId('picture-repeat-warps-32')).toBeNull();
    await fireEvent.press(screen.getByTestId('picture-repeat-toggle'));
    expect(project(id).repeat).toBe('auto');
  });

  it('hides the thread count while every repeat is the same; shows it when the switch is off or nothing repeats', async () => {
    const counted = { warps: 30, rows: 50, rowsPerWarp: 2, rowsPerWarpRaw: 1.9, pitchX: 16, pitchY: 4, confidence: 0.4 };
    let none = false;
    media.buildPicture.mockImplementation((p) =>
      Promise.resolve({ ...fixture(p.rows || 4), W: p.warps, grid: new Uint8Array(p.warps * 4), H: 4, analysis: { level: 'good', score: 0.9, recommendedWarps: null, reasons: [], lightingCorrected: false, mergedColors: 0 }, threads: counted, repeat: none ? null : found(p.repeat === 'auto') }),
    );
    const id = seed({ algo: 2, source: 'weaving' });
    await render(<PictureGuide projectId={id} />);
    await settle();
    expect(screen.getByTestId('picture-repeat')).toBeTruthy();
    expect(screen.queryByTestId('picture-threads')).toBeNull();
    await fireEvent.press(screen.getByTestId('picture-repeat-toggle'));
    await settle();
    expect(screen.getByTestId('picture-threads-line')).toHaveTextContent(pictureCopy.threadsLine(30, 50));
    await fireEvent.press(screen.getByTestId('picture-repeat-toggle'));
    await settle();
    expect(screen.queryByTestId('picture-threads')).toBeNull();
    none = true;
    await act(async () => useProjects.getState().updatePicture(id, { k: 3 }));
    await settle();
    expect(screen.queryByTestId('picture-repeat')).toBeNull();
    expect(screen.getByTestId('picture-threads-line')).toHaveTextContent(pictureCopy.threadsLine(30, 50));
  });

  it('no card for a plain picture, or when nothing repeats', async () => {
    withRepeat();
    await render(<PictureGuide projectId={seed({ algo: 2 })} />);
    await settle();
    expect(screen.queryByTestId('picture-repeat')).toBeNull();
    media.buildPicture.mockImplementation((p) => Promise.resolve({ ...fixture(p.rows || 4), repeat: null }));
    await act(async () => useProjects.getState().updatePicture(Object.keys(useProjects.getState().projects)[0], { source: 'weaving' }));
    await settle();
    expect(screen.queryByTestId('picture-repeat')).toBeNull();
  });
});
