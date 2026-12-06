# Picture mode v4: repeating patterns, made clean and even

You are working in /home/user/oh-a-twill. Read `CLAUDE.md`, `docs/design.md`, `docs/briefs/picture-v2.md` and `docs/briefs/picture-v3.md` (what was built last). Then read the current code in `src/engine/picture` (especially `v2.ts`, `threads.ts`, `analyze.ts`), `src/media`, `src/features/picture`, `src/store`, and `src/weave/PicturePreview.tsx`. The code is the truth.

## The problem

The owner tried weaving mode on a close-up of a patterned fabric. It is:
- a gold ground;
- pink weft floats forming a diagonal lattice of large diamonds, with a small diamond cluster of floats in the middle of each diamond.

They cropped about 2 repeats across and 2 down, and wove it at 24 warps. The result is a noisy two-colour scatter:
- the diagonal lines break up;
- no two repeats match;
- there is no symmetry.

The owner's words: "if it’s using a photo of a weaving I would think it would be more uniform and have some basic shape recognition."

The test images are not committed. They are cut from the owner's screenshot, and the area outside the crop box is dimmed by the app's overlay:
- `/tmp/claude-0/-home-user-oh-a-twill/75cbfee9-8315-5c39-8d91-e1ec5c07efa9/scratchpad/photo3/diamonds-crop.png` (476×451) is the undimmed area the owner cropped. Use this one.
- `.../photo3/diamonds.png` is the whole screenshot of the photo, with the box.

The owner's two screenshots, the crop step and the bad preview, are `/tmp/claude-0/-home-user-oh-a-twill/75cbfee9-8315-5c39-8d91-e1ec5c07efa9/images/7.webp` and `8.png`.

**Why it fails:**
- The fabric has far more threads than 24 warps; each pink float spans several of them. So every cell lands on an arbitrary mix of float and ground.
- Each cell is decided on its own, so nothing ties the repeats together.

Woven patterns are almost always **repeats**, often mirror-symmetric. The engine should find the repeat, build one clean motif from all of its copies, and weave that motif evenly.

## Decisions (made by the conductor; build exactly this)

### A. Find the repeat (engine, pure TS, deterministic)

`findRepeat(labels | pixels, W, H) → { a: [dx, dy], b: [dx, dy], confidence } | null`

- Work on the weaving-mode, texture-removed image, clustered at high resolution (about 256 px on the long side). Use the OKLab a/b channels or one-hot cluster maps.
- Compute 2D autocorrelation, FFT or direct, whichever fits the time budget.
- Find the lattice as the two shortest independent peak vectors.
  - Support rectangular lattices and centred (offset or half-drop) lattices. Diamond lattices are usually centred.
  - Snap vectors that are nearly axis-aligned to the axis.
- Require at least 1.5 repeats in each direction inside the crop. Otherwise return null.
- `confidence` is the normalised peak height. Return null below a tuned threshold.
- Limits:
  - the v3 owner photo (`scratchpad/photo2/piece.jpg`, a colour-block panel) must return null;
  - the flower and the v2 test images must return null;
  - noise must return null.
- Budget: under 300 ms for a 1024 px picture in Node.

### B. Build one clean motif

1. **Fold:** map every pixel into the fundamental cell, modulo the lattice. Vote per motif pixel (cluster labels), so that every copy of the repeat contributes. This is what removes the noise.
2. **Symmetry:**
   - Test the folded motif for mirror-x, mirror-y and 180° rotation, around the best centre. Allow for a centre shift.
   - Enforce each symmetry that agrees on at least 0.85 of pixels (tune it and record the value), by voting over the symmetry orbit.
   - Report which symmetries were found.

### C. Put it on the loom grid

- **Repeat size in cells:**
  - `repeatWarps` = round(lattice width / crop width × warps).
  - `repeatRows` follows from the lattice height, `rowsPerWarp` and the measured thread aspect. Use `estimateThreads` if confident; otherwise square pixels × rowsPerWarp.
- **Rasterise** the clean motif once at repeatWarps × repeatRows cells, by majority vote per cell.
- Then enforce the same symmetries again on the **discrete** tile, mirroring cells, so the woven motif is exactly symmetric.
  - For an even/odd size mismatch, pick the centre that keeps the motif's axis on a cell centre or a cell edge, whichever loses less.
- **Tidy the tile:**
  - Remove isolated single cells that break a run, but never break a 1-cell-wide diagonal line.
  - A diagonal line must stay connected: each step moves exactly one cell across and one up, or a fixed slope pattern.
  - Shape recognition at this level is enough: continuous lines and solid diamonds.
- **Tile** the discrete motif across the whole grid (warps × rows) using the lattice offset, so every repeat is cell-identical.
  - Choose the phase so that the crop's top-left matches the photo.
  - Don't let a symmetric pattern start mid-motif if a whole-repeat start is available. Prefer a phase that centres the pattern horizontally.
- **Warp suggestions:**
  - Compute counts that give whole repeats with at least 10 cells per repeat across, between 16 and 120.
  - For example, 24 = 2 × 12, 32 = 2 × 16, 36 = 3 × 12, 40 = 2 × 20.
  - Prefer the owner's current warps if it already gives whole repeats.

### D. When it is used, and the UI

- **Repeat mode** applies only in weaving mode, when `findRepeat` is confident.
- **Store, contract change (authorised):** add `repeat: 'auto' | 'off'` to `PictureProject`. The default is `'auto'`; the migration sets existing projects to `'off'`, so their grid never changes.
- **"How this will weave" card**, in weaving mode when a repeat is found, shows:
  - "We found a repeating pattern: {r} across, {s} up. Every repeat is woven the same.";
  - when a symmetry was found, the hint "The pattern is mirrored, so we made both halves match.";
  - a switch, "Make every repeat the same", on by default. Off falls back to v3 per-cell.
  - Suggested warp counts as chips: "Use {N} warps ({k} repeats of {n})". Show at most 3, nearest to the current warps first.
- **Analysis in repeat mode:**
  - Score fidelity against the folded, symmetrised source tiled back over the crop, not the raw photo. The repeat is the ground truth.
  - Show `too-detailed` with "Try {N} warps" when the motif has fewer than about 10 cells across, or when the tile's fidelity to its own clean motif is under 0.75.
- **Copy:** put it in `src/features/picture/copy.ts`, in sentence case with typographic apostrophes and US spelling.

## The bar (the conductor will check the images)

**On `diamonds-crop.png` in weaving mode, at the warp count the owner used (24):**
- `findRepeat` finds about 2 repeats across and 2 up. Report the lattice vectors.
- Two colours: pink and gold.
- **Every repeat is cell-identical.**
- The lattice reads as continuous diagonal lines forming diamonds, with a small solid diamond centred in each.
- Mirror-symmetric left/right and top/bottom.
- At 12 cells per repeat it will be coarse, and that is fine. It must still look like a deliberate diamond pattern, not noise.

**At the suggested larger count (32 or 40):** the same, with more detail. For example, the centre diamond becomes a diamond of floats, or a solid diamond with a clear point.

**Regression:**
- `piece.jpg` (v3), the flower and the v2 owner photo (`scratchpad/photo/owner.jpg`) produce exactly the same grids as now. `findRepeat` must return null on them; write tests that pin this where you can.
- The v2 and v3 performance budgets still hold.

**Save these as `scratchpad/photo3/v4-*.png` and look at them yourself:**
- the preview at 24;
- the preview at the suggested count;
- the folded motif, enlarged;
- the card.

If you can't meet the bar, say so plainly with the images; don't tune tests to pass.

## Tests

**Synthetic generator in `testImages.ts`:** a diamond lattice of float "bumps" on a ground, with thread texture, a lighting gradient, noise and a slight random jitter per repeat.

**Engine tests:**
- `findRepeat` recovers the lattice, both rectangular and centred, within 3%;
- null on non-repeating images;
- the fold removes noise: the clean tile matches the generator's tile at 95% or more;
- symmetry is detected and enforced;
- the discrete tile is exactly symmetric;
- tiling gives cell-identical repeats;
- diagonal lines stay connected after the tidy;
- the warp suggestions are correct;
- results are deterministic.

**Store test:** the migration (`repeat: 'off'` for existing projects; new projects `'auto'`).

**Component test:** the card's copy, the switch and the chips.

**New e2e:** a synthetic diamond PNG in weaving mode shows the card. The preview's repeats are identical; check by reading the grid through the existing test hooks. "Use {N} warps" applies N.

**Done:**
- `npm run check`, `npm run e2e` and `npm run e2e:pwa` green.
- Regenerate `docs/screens` if picture screens change.

## Split and report

One agent. Engine (A–C) first, then **report** with the bar images and lattice numbers. Continue with D without waiting, unless told otherwise.

**Final report (short):**
- what you built;
- tuned values;
- the bar results with image paths;
- test summary lines;
- anything below the bar, stated plainly.

**You may edit:**
- `src/engine/picture` (v1 and its fixtures untouched; v2/v3 picture-mode output unchanged);
- `src/media`;
- `src/store` (the `repeat` field and migration);
- `src/features/picture`;
- `src/weave` (only if needed);
- `e2e`;
- `docs/screens`.

No new dependencies. No git.
