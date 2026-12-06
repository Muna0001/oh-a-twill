/**
 * User-facing strings for the picture guide. Wording is the reference web app's
 * (reference/web/index.html: `renderWarp`, `renderPic`, `renderPicRow`, `renderBar`), verbatim.
 */
import type { PicWeave } from '@/engine';

const plural = (n: number): string => (n > 1 ? 's' : '');

export const pictureCopy = {
  /* Warp threads */
  warpTitle: 'Warp threads',
  warpFit: (warps: number): string => `Your picture will be ${warps} squares wide`,
  warpLabel: 'Number of warp threads',
  fewerWarps: 'Fewer warps',
  moreWarps: 'More warps',

  /* Picture panel */
  pictureTitle: 'Picture',
  useAnother: 'Use another',
  addTitle: 'Add a picture',
  addHint: 'Works best: bold shapes, a few flat colors, a plain background, and even light. Photos of fabric or tiny details don’t translate well.',
  choose: 'Choose a picture',
  camera: 'Take a photo',
  dropHere: 'Drop a picture here',
  thumbLabel: 'Your picture',
  size: (W: number, H: number, colors: number): string => `${W} warps by ${H} rows, ${colors} yarn colors`,
  squares: (n: number): string => `${n} squares`,
  paletteLabel: 'Yarn colors',
  how: (weave: PicWeave): string =>
    weave === 'plain'
      ? 'Pictures weave as tapestry: plain weave packed down so the weft hides the warp. Weave each color back and forth in its own section.'
      : 'Pictures weave as twill tapestry: 2/2 twill packed down so the weft hides the warp. Weave each color back and forth in its own section, keeping the twill going row by row.',
  updating: 'Updating…',

  /* Settings */
  weave: 'Weave',
  weaveTwill: '2/2 twill',
  weavePlain: 'Plain weave',
  colors: 'Colors',
  fewerColors: 'Fewer colors',
  moreColors: 'More colors',
  rows: 'Rows',
  fewerRows: 'Fewer rows',
  moreRows: 'More rows',
  matchShape: 'Match the picture’s shape',
  density: 'Row density',
  // The brief's "Square (1×)", "Medium (1.5×)", "Packed (2×)" do not fit three across a phone,
  // so the buttons show the multiple and the hint (and each button's spoken label) the words.
  densityHint: 'How many rows fit in the width of one warp: 1× is square. Weft-faced weaving packs more rows, 1.25× to 2×.',
  densitySquare: '1×',
  densityLight: '1.25×',
  densityMedium: '1.5×',
  densityPacked: '2×',
  densitySquareLabel: 'Square, 1 row per warp width',
  densityLightLabel: '1.25 rows per warp width',
  densityMediumLabel: 'Medium, 1.5 rows per warp width',
  densityPackedLabel: 'Packed, 2 rows per warp width',
  cleanup: 'Cleanup',
  tidy: 'Remove single-square specks',

  /* Row card */
  row: (r: number): string => `Row ${r}`,
  of: (H: number): string => `of ${H}`,
  sections: (n: number): string => `${n} section${plural(n)}`,
  same: 'Same colors as the last row.',
  weaveEach: 'Weave each section across and back with its color.',
  restart: 'Back to row 1',
  finished: 'Finished',
  twining: (n: 1 | 2): string => `Twining ${n} of 2`,
  twiningLabel: 'Start and finish with twining',
  twiningHint: '2 rows of twining before row 1 and after your last row, to lock the edges.',
  twiningField: 'Twining',
  finishedSub: (H: number): string => `All ${H} rows are woven. Nice work.`,

  /* Woven preview */
  previewTitle: 'Woven preview',
  previewHint: 'Each square is one warp by one row. Row 1 is at the bottom. Tap a row to jump to it.',
  previewHintLooking: 'Each square is one warp by one row. Row 1 is at the bottom.',

  /* Bottom bar */
  back: 'Back',
  previousRow: 'Previous row',
  rowDone: 'Row done',

  /* Crop (picture v2) */
  crop: 'Crop',
  cropTitle: 'Choose the part to weave',
  cropHint: 'Drag the box to move it, or a corner to resize it.',
  cropWhole: 'Use whole picture',
  cropArea: 'Use this area',
  cropBoxLabel: 'Area to weave',
  cropCorner: (corner: 'top left' | 'top right' | 'bottom left' | 'bottom right'): string => `Resize from the ${corner} corner`,
  cropped: 'Cropped',

  /* Photos of weavings (picture v3) */
  weavingLabel: 'This is a photo of a weaving',
  weavingHint: 'We’ll read the yarn colors and count the warps and rows for you.',
  weavingField: 'Photo',
  weavingOffer: 'This looks like a photo of a weaving.',
  weavingOfferAction: 'It’s a weaving',
  weavingFramed: 'We framed the woven part. Move the box if it’s off.',
  threadsLine: (warps: number, rows: number): string => `This looks like about ${warps} warps and ${rows} rows.`,
  threadsNote: 'We counted the bumps in the yarn. Check against your loom: photos taken at an angle can throw it off.',
  useThreads: 'Use these',
  keepMine: 'Keep mine',

  /* How this will weave (picture v2) */
  howTitle: 'How this will weave',
  levelGood: 'Looks good',
  levelRough: 'Rough',
  goodLine: (warps: number): string => `Clear shapes at ${warps} warps.`,
  poorTitle: 'This picture won’t weave well',
  useWarps: (n: number): string => `Use ${n} warps`,
  fewerColorsAction: 'Fewer colors',
  weaveAnyway: 'Weave it anyway',
  reasonTooDetailed: (n: number): string => `The details are smaller than one warp. Try ${n} warps, or crop to the part you want.`,
  reasonTooDetailedForLoom:
    'This picture has more fine detail than a frame loom can show, even at 120 warps. Crop to a small area, or choose a picture with bold shapes.',
  reasonLowContrast: 'The colors are very close together, so the shapes blur into each other. A picture with stronger contrast will work better.',
  reasonTextured:
    'This looks like a close-up photo of fabric. The app turns flat shapes and colors into a woven picture, but it can’t copy raised stitches or texture.',
  hintLight: 'We evened out the lighting.',
  hintMerged: 'Some colors were almost the same, so we combined them.',

  /* Repeating patterns (picture v4) */
  repeatFound: (across: string, up: string): string => `We found a repeating pattern: ${across} across, ${up} up.`,
  repeatSame: 'Every repeat is woven the same.',
  repeatMirrored: 'The pattern is mirrored, so we made both halves match.',
  repeatToggle: 'Make every repeat the same',
  repeatUseWarps: (warps: number, repeats: number, cells: number): string => `Use ${warps} warps (${repeats} repeat${plural(repeats)} of ${cells})`,
  repeatWarpsLabel: 'Warp counts that weave whole repeats',

  /* Better matching offer, for pictures made before v2 */
  offer: 'Better picture matching is available',
  offerTry: 'Try it',
  offerTrying: 'This is your picture with better matching. Using it starts again from row 1.',
  offerUse: 'Use it',
  offerKeep: 'Keep current',

  /* Fallback (new: the reference has a single picture and no project list) */
  missingTitle: 'Project not found',
  missingMessage: 'It may have been deleted. Your other weavings are in Projects.',
  missingAction: 'Go to projects',
} as const;
