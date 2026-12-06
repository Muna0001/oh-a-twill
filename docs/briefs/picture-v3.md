# Picture mode v3: photos of weavings, and the right number of rows

You are working in /home/user/oh-a-twill (Expo SDK 58, React Native 0.88, web first). Read `CLAUDE.md`, `docs/design.md`, `docs/briefs/picture-v2.md` (what was built last), and the current code in `src/engine/picture`, `src/media`, `src/features/picture`, `src/store`, `src/weave/PicturePreview*`. The code is the truth.

## The problem (diagnosed by the conductor on the owner's photo)

The owner photographed a finished piece, held in their hand in a restaurant. They wove it on **24 warps**:

- an orange weft-faced panel, with the green warp showing through as dots in the top band;
- a green tapestry block in the middle, with raised X stitches;
- a cream twining row at the top and a cream band under the green;
- a tan band and long tan fringe at the bottom, and green warp loops at the top.

The photo is `/tmp/claude-0/-home-user-oh-a-twill/75cbfee9-8315-5c39-8d91-e1ec5c07efa9/scratchpad/photo2/piece.jpg` (1932×2576). Don't commit it.

The live app at 24 warps gave:

| Run | Size | Colors | Rating |
|---|---|---|---|
| Whole picture | 24 × 32 | Orange, Light orange, Brown, Green | Won't weave well |
| Cropped to the panel (x 0.18, y 0.215, w 0.56, h 0.455) | 24 × 26 | Orange, Green, Green 2, Orange 2 | Won't weave well |

The conductor's script that drove it is `scratchpad/photo2/run.cjs`.

Causes:

1. **Rows assume square cells.** Auto rows = warps × (h / w). In weft-faced weaving the weft packs down, so one warp's width holds about 1.5–2 rows. The panel is about 40 rows, not 26. This affects every picture.
2. **Yarn texture splits colors.** Each yarn bump has a lit top and a shadowed side, so k-means spends its slots on light and dark versions of the same yarn. The cream yarn (a real, small, distinct color) gets dropped.
3. **Texture is scored as detail.** Yarn bumps are high-frequency edges, so fidelity is low and the piece is rated "won't weave well", even though it really was woven at 24 warps.
4. **Background.** The hand, the room and the fringe get turned into yarn colors. Crop fixes it, but the person has to find the woven area by hand.

## Decisions (made by the conductor; build exactly this)

### A. Row density (all picture projects)

- **Contract change (authorised):** add `rowsPerWarp: number` to `PictureProject`. It is the number of rows that fit in one warp's width.
- **Auto rows** = round(warps × (cropH / cropW) × rowsPerWarp), using the cropped pixel aspect. Clamp as today.
- **Migration:**
  - Bump the projects persist version.
  - Existing picture projects get `rowsPerWarp: 1`, so their grid never changes mid-weave.
  - New picture projects get `1.5`.
- **UI:** a segmented control in the picture settings area, "Row density", with the hint "How many rows fit in the width of one warp. Weft-faced weaving packs more rows."
  - Options: "Square (1×)", "Medium (1.5×)", "Packed (2×)".
  - Changing it on a project that has started weaving uses the same confirm and reset rules as changing warps or rows today.
- **Preview:** `PicturePreview` draws each cell 1/rowsPerWarp as tall as it is wide, so the preview has the shape of the real piece. Keep fit-to-width and zoom working. The row guide is unchanged.

### B. "This is a photo of a weaving" mode

- **Contract change (authorised):** add `source: 'picture' | 'weaving'` to `PictureProject`. Existing projects and the default are `'picture'`.
- **Crop step:**
  - Add a switch, "This is a photo of a weaving", with the hint "We’ll read the yarn colors and count the warps and rows for you."
  - Also offer it, as an auto-suggestion, when the engine detects regular thread texture (see C). Never switch it on silently.
- **Engine, weaving mode (v2 pipeline variant, pure TS, deterministic):**
  1. **Texture removal.** Before clustering, smooth at the measured thread scale (C) so that each yarn bump becomes one flat patch. For example, use a median over a window of about one thread pitch, or pick each cell's colour from its lit half, which already exists for display colours. Choose and say which.
  2. **Yarn colours, not light and shade.**
     - Cluster with lightness down-weighted relative to a and b (OKLab), say L × 0.5. Tune it, and record the final value.
     - Then merge clusters whose hue and chroma match within a tolerance while lightness differs. The lit and shadowed sides of one yarn become one colour.
     - Keep the v2 trade step, so a small, distinct colour (the cream) beats a near-duplicate shade.
     - Display colours stay the lit-half colours.
  3. **Scoring.** Compute fidelity against the texture-removed source, not the raw photo. Do not raise `textured-photo` in weaving mode.
  4. **Warp show-through.** Green warp dots in orange weft are smaller than one cell; the majority vote should already drop them. Check it does in the top band.
- **Suggested crop:**
  - When the mode is on, propose a crop around the woven area, using thread texture regularity (C) and/or the region with the strongest periodic signal.
  - Exclude the fringe, loops, hand and background.
  - Show it as the initial rectangle in the crop step; the person can adjust it.
  - If detection is not confident, start with the whole picture as today.

### C. Estimate warps and rows from the photo

- **Engine function** `estimateThreads(pixels, crop) → { warps: number | null, rowsPerWarp: number | null, confidence: number }`.
  - Use periodicity: autocorrelation or FFT of luminance along x, giving the warp/bump pitch, and along y, giving the row pitch, inside the woven area.
  - warps = crop width / x pitch. Be careful: in weft-faced weave the horizontal repeat of bumps can be one warp or two, so test which matches the owner's photo (24).
  - rowsPerWarp = x pitch / y pitch, snapped to the nearest of 1, 1.5 or 2 for the setting. Also report the raw value.
  - Keep it under 300 ms for a 1024 px picture in Node.
- **UI (weaving mode only):** in the crop step or the "How this will weave" card, show "This looks like about {N} warps and {M} rows." with "Use these" and "Keep mine". Never apply it silently.
  - If confidence is low, show nothing.
  - Copy: "We counted the bumps in the yarn. Check against your loom: photos taken at an angle can throw it off."

### D. Copy

All copy goes in `src/features/picture/copy.ts`: plain, sentence case, US spelling, typographic apostrophes. You may adjust the wording above slightly for fit, but say what you changed.

## Tests and evidence

- **Engine unit tests:**
  - `estimateThreads` on synthetic woven textures: a weft-faced bump grid with a known pitch, two colour blocks and a lighting gradient. It must recover warps within ±1 and rowsPerWarp within 0.2.
  - Lightness-weighted clustering merges a lit/shaded pair but keeps a cream yarn distinct.
  - The auto-rows formula with rowsPerWarp.
  - Determinism.
  - Weaving mode does not raise `textured-photo` on the woven synthetic, while picture mode still does on the picture-v2 test image (b).
- **Store tests:**
  - The migration: old projects get rowsPerWarp 1 and source 'picture'; new ones get 1.5.
  - Row density changes follow the reset rules.
- **The bar, on the owner's photo, in weaving mode:**
  - Whole picture: the suggested crop is roughly the woven panel (about x 0.18, y 0.215, w 0.56, h 0.455; give or take a few percent is fine, and it must leave out the fringe).
  - The estimate says about 24 warps (22–26), and about 38–44 rows for the panel. Say what it gives.
  - At 24 warps, 4 colours: the palette is orange, green, cream (or a light peach) and tan. At most one orange and one green, unless a real second yarn is present.
  - Rated at least "Rough", not "won't weave well".
  - The green block reads as a clear shape with its stepped top.
  - Save the previews as `scratchpad/photo2/v3-*.png` (whole, suggested crop, after "Use these") and look at them yourself. If you can't meet the bar, say so plainly with the images; don't tune tests to pass.
- **Regression:**
  - picture-v2 behaviour is unchanged in picture mode: the flower is good at 24, and the owner's first photo (`scratchpad/photo/owner.jpg`) still gives the same warning.
  - The analysis performance budgets from v2 still hold.
- **Done:** `npm run check`, `npm run e2e`, `npm run e2e:pwa` green, plus new e2e checks:
  - row density changes the preview's shape and row count;
  - weaving mode with "Use these" sets warps and rows (use a synthetic woven PNG).
- **Screenshots:** regenerate `docs/screens` if picture screens changed.

## Split

One agent, in this order:

1. A (row density: store, engine and preview).
2. The engine for B and C. **Report then**, with the owner-photo numbers and previews, so the conductor can check them.
3. Then continue with the UI without waiting, unless told otherwise.

You may edit:

- `src/engine/picture` (keep v1 and its fixtures untouched);
- `src/media`;
- `src/store` (the picture fields, the migration and the actions);
- `src/features/picture`;
- `src/weave` (PicturePreview);
- `e2e`, `docs/screens`.

No new dependencies. No git.
