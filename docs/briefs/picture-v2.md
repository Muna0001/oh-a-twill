# Picture mode v2: pictures that look like the picture, and honest warnings

You are working in /home/user/oh-a-twill (Expo SDK 58, React Native 0.88, web first). Read `CLAUDE.md`, `docs/design.md`, and the current code in `src/engine/picture`, `src/media`, `src/features/picture`, `src/store`. The code is the truth; PLAN.md is older.

## The problem (diagnosed by the conductor on the owner's photo)

The owner photographed a woven piece: a white and pale-blue raised-dot motif on tan plain weave, with a border at the top. The app produced a blurry tan/grey blob at every warp count, from 24 to 120, cropped or not. With k = 4 the palette was "Orange #836e54, Brown #70583d, Gray #8c8372, Gray #9faba6". Causes:

1. **Uneven lighting.** The background is lit top-left and darker bottom-right. K-means spends two of its colours on that gradient.
2. **Averaging.** Each cell is the mean of its 4×4 block, so a small white dot on tan becomes a mid grey. The motif dissolves.
3. **RGB distance.** Pale blue vs white vs warm grey are close in RGB, so the blue diamonds merge into grey. The distance needs to be perceptual.
4. **No crop.** The border and empty cloth use up colours and warps.
5. **Photos of textured cloth.** Each thread's light and shadow is high-frequency noise.

## Decisions (made by the conductor; build exactly this)

### A. Engine (`src/engine/picture`, pure TypeScript)

Add a **v2 pipeline** next to v1. Keep v1 exactly as it is: its golden fixtures stay green, and existing picture projects keep their grid (see D).

1. **Lighting correction.**
   - Estimate the illumination as a heavy blur of luminance (box blur repeated 3 times, radius about 1/8 of the image's short side, computed at sampling resolution). Divide it out (Retinex-style flat-field), then re-scale to the image's median luminance.
   - Only apply it when the low-frequency luminance range is more than 12% of full scale; otherwise skip.
   - Record in the result whether it was applied.
2. **Perceptual colour.** Convert to OKLab before clustering. K-means++ in OKLab, with the same fixed-seed PRNG, so results are deterministic.
3. **Majority vote per cell instead of averaging.**
   - Cluster the pixels at sampling resolution (4×4 sub-pixels per cell, or more if you need: say).
   - Each cell takes the most common cluster among its sub-pixels.
   - Ties go to the cluster with the larger OKLab distance from the image's dominant colour, so small features survive.
4. **Merge near-duplicate colours.** After clustering, merge any two clusters closer than ΔE_OK 0.06, then re-run assignment. This frees slots for real colours, so the palette may come out smaller than k. Report it.
5. **Tidy** as today, but on the vote result.
6. Same output type, `PictureGrid` (with `palette`), plus an `analysis` object (B).

### B. Analysis (`analyzePicture`) and the warp recommendation

Return:

```
{
  level: 'good' | 'rough' | 'poor',
  score: number,               // 0..1 fidelity
  recommendedWarps: number | null,
  reasons: Reason[],
  lightingCorrected: boolean,
  mergedColors: number,
}
```

`Reason` is a code plus numbers, so copy can live in the UI.

- **Fidelity:**
  - Quantize the source at high resolution: the long side at 240 px, same palette. That is the "ideal".
  - Upscale the woven grid to the same size, nearest neighbour.
  - The score blends pixel agreement (70%) with edge agreement (30%): the share of ideal edges that are within 1 px of a grid edge.
  - Levels: good ≥ 0.80, rough ≥ 0.65, poor < 0.65. Tune these on the test set below and record the final values.
- **`recommendedWarps`:** the smallest W from the current warps up to 120, in steps of 4, whose score is ≥ 0.80. `null` if none reaches it. Cache per image, crop and k, and keep it fast: run at most 30 trials using the sampled pixels.
- **Reason codes:**

  | Code | When |
  |---|---|
  | `too-detailed` | Rough or poor at the current warps, and a higher W fixes it. Carries `recommendedWarps`. |
  | `too-detailed-for-loom` | Poor, and nothing up to 120 warps reaches good. |
  | `low-contrast` | The two most different palette colours are under ΔE_OK 0.12 apart. |
  | `textured-photo` | Fine-scale luminance variance is high relative to the contrast between palette colours. Tune it on the test images: the owner's photo must trigger it, the flower must not. |
  | `uneven-light-corrected` | Information only. |
  | `colors-merged` | Information only. |

### C. Cropping

- **New picture flow:** after picking, show a crop step. The picture is shown with a draggable, resizable rectangle (corner handles, 44 pt targets), "Use whole picture" and "Use this area".
- Store the crop on the project as a normalised rect `{x, y, w, h}` in 0..1, and apply it in `samplePicture` and `buildPicture`.
- **Edit later:** "Crop" next to "Use another" in the picture panel.
- **Aspect:** the crop sets the aspect, so auto rows follow the crop.
- Make it work on web (pointer events) and native (PanResponder or gesture handler, which is already a dependency).

### D. Versioning (contract change authorised by the conductor)

- Add to `PictureProject`: `algo: 1 | 2` and `crop: {x, y, w, h} | null`.
- Migration: existing picture projects get `algo: 1, crop: null`, so their grid does not change mid-weave. New picture projects get `algo: 2`.
- An existing project shows a one-line offer, "Better picture matching is available", with "Try it". Trying it previews v2; the user confirms "Use it" (row goes back to 1) or "Keep current".

### E. Telling the person, instead of weaving a bad picture

Show a **"How this will weave"** card above the row card, using the design system (Tip, Chip tones):

- **Good:** a mint "Looks good" chip and one line, e.g. "Clear shapes at 24 warps."
- **Rough:** a marigold "Rough" chip, the reasons in plain words, and actions:
  - "Use {N} warps" (one tap sets warps), when `recommendedWarps` is set;
  - "Crop";
  - "Fewer colors", when relevant.
- **Poor:** a marigold card titled "This picture won’t weave well", with the reasons and actions.
  - The row guide stays hidden behind a secondary "Weave it anyway" button. It is not blocked forever, and the choice is remembered on the project.

Copy for the reasons (put it in `src/features/picture/copy.ts`; plain, US spelling):

| Reason | Copy |
|---|---|
| `too-detailed` | "The details are smaller than one warp. Try {N} warps, or crop to the part you want." |
| `too-detailed-for-loom` | "This picture has more fine detail than a frame loom can show, even at 120 warps. Crop to a small area, or choose a picture with bold shapes." |
| `low-contrast` | "The colors are very close together, so the shapes blur into each other. A picture with stronger contrast will work better." |
| `textured-photo` | "This looks like a close-up photo of fabric. The app turns flat shapes and colors into a woven picture, but it can’t copy raised stitches or texture." |
| `uneven-light-corrected` | "We evened out the lighting." (small hint text) |
| `colors-merged` | "Some colors were almost the same, so we combined them." (small hint text) |

**Before picking:** in the add-picture card, replace the hint with: "Works best: bold shapes, a few flat colors, a plain background, and even light. Photos of fabric or tiny details don’t translate well."

### F. Tests and evidence

- **Engine unit tests:** OKLab conversion, the lighting correction (a synthetic gradient becomes flat), majority vote (a 1-sub-pixel speck loses to 15; 2-way ties go to the less dominant colour), the merge threshold, determinism (same input, same output), the analysis levels on synthetic cases, and the warp recommendation.
- **Synthetic test images,** generated in tests and kept small; don't commit photos:
  - (a) the flower sample, which should be good at 24;
  - (b) a tan plain-weave-like texture with a lighting gradient and small white and pale-blue dot clusters, imitating the owner's photo. At 24 warps it should be poor and `textured-photo`; cropped to the motif at the recommended warps it should be at least rough, with the blue as its own palette colour;
  - (c) a low-contrast image, which should give `low-contrast`;
  - (d) a fine checkerboard, which should give `too-detailed-for-loom`.
- **Visual check on the owner's real photo,** which is not committed: `/tmp/claude-0/-home-user-oh-a-twill/75cbfee9-8315-5c39-8d91-e1ec5c07efa9/scratchpad/photo/owner.jpg`. Run v2 at 24 warps uncropped, and cropped to the motif (roughly x 0.2, y 0.35, w 0.7, h 0.55) at 24 and at the recommended warps. Save the previews next to it as `v2-*.png`, and compare them with the v1 images already there (`full-24.png`, `crop-48.png`, …). Look at them yourself.
  - **The bar:** cropped at the recommended warps, the white motif's outline and the blue diamonds are clearly visible, on a single tan background colour.
  - **If you can't meet the bar,** say so plainly with the images; don't tune tests to pass.
- **Performance:** analysis, including the recommendation search, under 1.5 s for a 1024 px picture in Node. Building at 120×400 stays under 1.5 s.
- **Done:** `npm run check`, `npm run e2e`, `npm run e2e:pwa` green, plus new e2e checks for the flower (good card), the poor case (card shown, guide hidden, "Weave it anyway" reveals it), and "Use {N} warps" applying N.

## Split

This is one agent, working in this order: A+B (engine), then D (store), then C and E (UI). Report after A+B with the owner-photo previews before doing the UI, so the conductor can check the engine meets the bar. Then continue without waiting unless told otherwise.

You may edit:
- `src/engine/picture` (keep v1 and its fixtures untouched);
- `src/media`;
- `src/store` (the picture fields and the migration);
- `src/features/picture`;
- `src/weave` (only if a component is needed);
- `src/ui` (only a small crop primitive, if it really belongs there);
- `e2e`, `docs/screens`.

No new dependencies. No git.
