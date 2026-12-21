# Timing a wide damped blend

How long does `k.implicit` take to build a goo-sized tree joined by one wide
`damped` union? This note answers that. The answer sets the default and the top
of the "gooeyness" control of the goo reference part.

## The tree

`scripts/bench-goo.mjs` builds one fixed tree:

- 24 tapered `tube` strands,
- 30 flat puddle lobes,
- 6 drip pieces (3 tapered capsules and 3 bulbs),

all 60 children in one `union` with `damped: true`, cut flat at z = 0.

The shapes come from the slime-stand spike's layout at seed 12 (with `drips: 3`).
The script holds them as plain data. Each lobe is a flat cylinder rounded by
1.5 mm, 3.6 mm high above z = 0, with the same area as the spike's ellipse. The
spike's lobes were flat ellipsoids; their low growth bound makes the union's
sampling box too large. The lobes are the first 30 of the layout's 40. The drips
hang where the spike's gamepad was, so with no gamepad they float. That is why
most rows have 2 pieces.

The tree is built on a preview kernel (`preview: grid`) for `k` = 3, 6 and 9 at a
1.5, 1.2 and 1.0 mm grid. The same tree with a plain (not damped) union at
`k` = 3 is built for comparison. One build at a 2 mm grid comes first, as a
warm-up.

The native core is on. The script loads the core's full build and turns on
`setFullCoreRequired`, so a build that cannot run natively throws instead of
meshing in JS. At the end it prints `coreStatus()`: every run reported no
fallback and no refused meshes.

## Results

Machine: MacBook Pro (MacBookPro18,2), Apple M1 Max, 10 cores (8 performance,
2 efficiency), 32 GB. Node 24.16.0. partforge commit `54490c0d`.

Median of three runs (each a fresh process). Time is wall clock for one
`k.implicit` call; CPU time was 5–15% higher.

| union | k | grid | build (ms) | triangles | volume (cm³) | pieces |
| --- | --- | --- | --- | --- | --- | --- |
| damped | 3 | 1.5 | 335 | 81,424 | 49.9 | 2 |
| damped | 3 | 1.2 | 394 | 127,734 | 50.0 | 2 |
| damped | 3 | 1.0 | 477 | 186,296 | 50.1 | 2 |
| damped | 6 | 1.5 | 419 | 87,424 | 62.6 | 2 |
| damped | 6 | 1.2 | 500 | 136,166 | 62.8 | 2 |
| damped | 6 | 1.0 | 616 | 196,078 | 62.9 | 2 |
| damped | 9 | 1.5 | 524 | 95,608 | 83.3 | 1 |
| damped | 9 | 1.2 | 667 | 149,548 | 83.5 | 1 |
| damped | 9 | 1.0 | 772 | 108,282 | 83.4 | 1 |
| plain | 3 | 1.5 | 449 | 83,606 | 51.6 | 2 |
| plain | 3 | 1.2 | 500 | 130,524 | 51.7 | 2 |
| plain | 3 | 1.0 | 606 | 189,500 | 51.8 | 2 |

The three runs were within 3% of each other in every row. No size was refused.

## What it means

- Every build is well under 4 s. `k` = 6 at 1.2 mm takes about 0.5 s.
- `k` = 9, the largest `k` measured, stays under 4 s at 1.2 mm (0.67 s).
- At `k` = 9 the blend joins the drips to the rest: one piece.
- The damped union at `k` = 3 is faster than the plain one (394 against 500 ms
  at 1.2 mm), with about 3% less volume.
- Time grows with `k`. A likely explanation, not measured: the blend widens the
  band the engine must sample.
- The triangle count at `k` = 9, 1.0 mm is lower than at 1.2 mm. A likely
  explanation, not measured: the preview cleanup decimates the large smooth
  surfaces more at that grid.

One run outside the script, at 1.2 mm only, went further: `k` = 12 took 0.95 s,
16 took 1.3 s and 20 took 1.8 s. These are single runs, not medians.

To repeat: `nvm use && node scripts/bench-goo.mjs`.

## The slime stand with branches (2026-12-20)

The numbers above time a test tree. The slime stand itself, a fresh preview build of its
`held` view at the defaults (1.2 mm grid, fresh process, median of three runs on the same
desktop):

| Branches | Default seed | Seed 7 |
| --- | --- | --- |
| 0 | 2.9 s | 2.5 s |
| 10 (the default) | 3.6 s | 3.4 s |

Ten branches add about 0.7–0.9 s, from the extra tubes and films in the crisp fillet. The
same build inside the full test suite, with other files running beside it, takes about
4.9 s; `test/slime-stand.test.js` holds it to its budget there. So "well under 4 s" above
is true of the test tree, and only just of the stand.

### Droop and smooth tubes (2026-12-20)

Droop (the stand's default, 0.25) does not move the stand's preview time: 3.5 / 3.4 s
(default seed / seed 7), as before; the same held at 0.15, the default when this was first
measured. Smooth tubes (`smooth: true` on every strand lobe and branch) were measured and
left off: 32.0 / 26.8 s, about nine times slower, with no difference visible at 1100 px.
