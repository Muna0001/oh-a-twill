# Twining at the start and end of a weave

You are working in /home/user/oh-a-twill (Expo SDK 58, React Native 0.88, React 19, web first). Read `CLAUDE.md`, `docs/design.md`, then the current code in `src/store`, `src/features/guide`, `src/features/picture`, `src/features/projects`, `src/weave`. The app has changed a lot since PLAN.md was written; the code is the truth.

## What the owner asked

"A toggle on each stitch that allows you to start and stop any pattern with two rows of twining to finish the weave on the loom."

## Product decisions (made by the conductor; build exactly this)

1. **Toggle:** a per-project setting, "Start and finish with twining", with the hint "2 rows of twining before row 1 and after your last row, to lock the edges."
   - Setup sheet: next to the other options, for new and existing pattern projects.
   - Picture guide: in its settings area.
   - New projects default to **on**. Existing projects default to **off**, because they are already being woven; the migration sets it off.
2. **Phases:** a project with twining goes through these, in order:
   1. `start` — twining rows 1–2
   2. `weave` — the normal rows
   3. `end` — twining rows 1–2
   4. `done`
3. **Pattern projects** have no last row.
   - The pattern guide gets a secondary button **"Finish weaving"** in the row card, next to "Back to row 1". It asks to confirm: "Finish with 2 rows of twining?" / "You can come back to the pattern if you change your mind." Then it moves to `end`.
   - With twining off, "Finish weaving" moves straight to `done`.
   - `done` shows the finished card ("Finished", "Your weaving is ready to come off the loom.") with a "Keep weaving" button that returns to the last pattern row.
4. **Picture projects:** after the last row (H), the `end` twining rows come automatically, then the existing Finished state.
5. **Numbering:**
   - Twining rows do not count as pattern rows. Row 1 of the pattern is still "Row 1". The drawdown, repeat and picture preview are unchanged.
   - During twining, the row card and the bottom bar show "Twining 1 of 2" / "Twining 2 of 2".
   - Back on the first pattern row goes back into the start twining. Back on the first end-twining row returns to the last pattern row.
6. **Direction:** twining row 1 starts at the project's start edge (the `side` setting) and row 2 comes back. Two rows end at the start edge, so pattern row 1 still starts from `side` and every pattern row keeps the direction it has today. End twining row 1 starts at the edge where the last woven row ended.
7. **Yarn:** the strip draws twining in **Color A**. The copy says any yarn works.

## Data (contract change authorised by the conductor)

- Add to `PatternProject` and `PictureProject` in `src/store/types.ts`: `twining: { enabled: boolean; phase: 'start' | 'weave' | 'end' | 'done'; row: 1 | 2 }`. `row` is the twining row within the current phase and is ignored in `weave`/`done`.
- Bump the projects persist version and migrate existing projects to `{ enabled: false, phase: 'weave', row: 1 }`.
- Store actions:
  - `setTwining(id, enabled)`. Turning it on at pattern row 1 before anything is woven moves to `start`. Turning it on later only affects the finish. Turning it off during `start` jumps to `weave` row 1; turning it off during `end` jumps to `done`.
  - Make `nextRow` and `prevRow` phase-aware, so the guides keep calling the same actions and they walk start → weave → end → done.
  - `finish(id)` and `resume(id)`.
- Keep every existing rule: reset rules, clamps, and pictures' H+1 meaning finished. For pictures, `row` stays the picture row, and the phase decides what the screen shows.
- Test the store thoroughly, including the migration and every phase boundary in both directions.

## Twining row card (both guides)

- **Header:** "Twining 1 of 2", a "Start" or "Finish" chip, and the direction pill.
- **Strip:** a new `TwiningStrip` in `src/weave` with the same well and warp numbers as `WarpStrip`. Two strands cross between every warp, so each warp has one strand in front and one behind, alternating. Draw them in Color A and a slightly lighter or darker version of it so the twist reads. In row 2, draw the twist the opposite way. It is decorative; give the card an accessibility sentence instead.
- **Steps** (vetted wording; use it verbatim, US spelling):
  - Twining row 1:
    1. "Cut a length of yarn about 4 times as wide as your warp and fold it in half."
    2. "Loop the fold around warp {edge}, so one strand lies in front of the warps and one behind."
    3. "At each warp, cross the strands: the back strand comes to the front and the front strand goes to the back, always crossing the same way."
    4. "At warp {other edge}, take both strands around it and turn back."
  - Twining row 2:
    1. "Twine back across the same way, but cross the strands the opposite way. The two rows make a neat chain."
    2. "At warp {edge}, finish with both strands at the back."
  - Then one tip line: start → "Push both rows down snugly against the bottom of the loom."; finish → "Push both rows down snugly onto your last row. Leave tails at least 10 cm (4 in) long to weave in later."
- **Bottom bar:** unchanged buttons; the centre label shows "Twining 1 of 2" during twining.
- **Haptics:** unchanged; the Row done haptic overlay keeps working in every phase.

## Stitch detail page

Under the Start weaving footer, or as a short line in the page, add: "Start weaving to add twining at the start and end." This tells people the option exists. The toggle itself lives in setup.

## Done means

- `npm run check`, `npm run e2e`, `npm run e2e:pwa` green.
- A new e2e flow: Quick start with twining on → Twining 1 of 2 → Twining 2 of 2 → Row 1 → a few rows → Finish weaving → confirm → Twining 1 of 2 (finish) → 2 of 2 → Finished → Keep weaving returns to the last row; reload keeps the phase.
- Picture flow: after the last row, end twining, then Finished.
- Screenshots at 390 px, light and dark, of a start twining row, an end twining row with the tip, the setup toggle and the Finish confirm, saved in `/tmp/claude-0/-home-user-oh-a-twill/75cbfee9-8315-5c39-8d91-e1ec5c07efa9/scratchpad/twining/`. Regenerate `docs/screens`.
- You may edit:
  - `src/store` (including the twining fields in `types.ts`)
  - `src/weave`
  - `src/features/guide`, `src/features/picture`, `src/features/projects`, `src/features/library`
  - `src/platform` (only if the haptic overlay needs it)
  - `e2e`, `docs/screens`
- No git.

## Report

Keep it short:
- the store API
- the phase rules as implemented, especially Back and Next at the boundaries
- screenshots
- anything you could not do
