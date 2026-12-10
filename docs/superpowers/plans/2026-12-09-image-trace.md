# Image Trace Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `partforge trace` turns a PNG into a `partforge-vector` document with one named shape per colour, whose colours tile exactly, and `partforge trace-edit` changes that trace with named operations.

**Architecture:** A pure-JS pipeline in `src/framework/trace/` over RGBA pixels: subject mask → colour map (one label byte a pixel) → cleaning → edits → outlines traced on the pixel-corner grid, where each boundary chain is simplified once and used by both neighbours. A recipe file is the source of truth; the vector document and the preview are made from it. The CLI does the file and PNG work.

**Tech Stack:** Plain ESM JavaScript, Node 24, vitest, `pngjs` (already a dependency; CLI and tests only). No new dependency.

**Spec:** `docs/superpowers/specs/2026-12-09-image-trace-design.md`. Read it first; this plan argues from it.

## Global Constraints

- Node 24. In a sandboxed shell `source nvm.sh` is blocked: prefix `PATH` with `~/.nvm/versions/node/v24.19.0/bin`.
- `src/framework/trace/` imports no DOM, no `node:`, no three.js, no paper.js, no `pngjs`, and nothing outside its own folder except `../geometry/js-math.js` (`hypot3`).
- No `Math.random`, no clock, no `Math.hypot`. The same recipe and pixels give the same bytes.
- Every refusal an option causes starts with `trace: ` and names the option, the value it got and the values it may give.
- Places (subject outline, `at`, `within`) are fractions of the image, origin top left, x right, y down. The document is millimetres, centred on the origin, y up.
- Palette: 2 to 8 colours. Image side cap: 1024 px. Label for "not subject": `NONE = 255`.
- Defaults: `widthMm` 100; `minFeatureMm` 1% of `widthMm`; `smoothMm` half of `minFeatureMm`.
- The butterfly photo is not ours and is never committed. Fixtures are drawn by a script.
- Bump `package.json` to `0.221.0` in this PR (Task 10). Never `npm publish`.
- On any failure, grep `docs/ERROR-PATTERNS.md` for the symptom first.

## Shared types

Every task uses these names. They live as JSDoc typedefs at the top of `src/framework/trace/index.js`.

```js
/** @typedef {{ width: number, height: number, data: Uint8Array | Uint8ClampedArray }} Pixels   RGBA, 4 bytes a pixel */
/** @typedef {{ width: number, height: number, lab: Float32Array }} LabImage                   3 floats a pixel */
/** @typedef {{ width: number, height: number, bits: Uint8Array }} Mask                        1 = subject */
/** @typedef {{ width: number, height: number, labels: Uint8Array }} LabelMap                  colour index, or NONE */
/** @typedef {{ name: string, hex: string }} TraceColor */
/** @typedef {[number, number]} Frac                                                           image fractions */
```

## File structure

| File | Responsibility |
|---|---|
| `src/framework/trace/lab.js` | sRGB ↔ Lab, median filter, area-average downscale, sharpness map. |
| `src/framework/trace/kmeans.js` | Seeded PRNG and k-means over n-dimensional points. |
| `src/framework/trace/palette.js` | Parse `--colors`, nearest colour, `auto:N`. |
| `src/framework/trace/subject.js` | Outline → mask, mask input, refinement. |
| `src/framework/trace/label-map.js` | Label, clean, connected regions, region facts. |
| `src/framework/trace/edits.js` | The edit ops: label map in, label map out. |
| `src/framework/trace/outline.js` | Junctions, chains, simplification, rings. |
| `src/framework/trace/preview.js` | Fill rings into RGBA pixels (even-odd scanline). Not in the spec's table; the spec's step 8 needs it. |
| `src/framework/trace/recipe.js` | Recipe schema, validation, defaults. |
| `src/framework/trace/index.js` | `traceImage`, the document writer, the public exports. |
| `src/trace.js`, `types/trace.d.ts` | The `partforge/trace` entry and its types. |
| `bin/trace-cli.js` | `trace` and `trace-edit`: argument parsing, files, PNG, printing. `bin/cli.js` only dispatches to it. |
| `scripts/make-trace-fixtures.mjs` | Draws the test PNGs and their true masks. Output committed under `test/fixtures/trace/`. |

## Review Focus

1. **A PNG with transparency.** A cut-out subject on a transparent ground is a likely input. Expected: a pixel with alpha under 128 is never subject, whatever `--subject` says. Test in Task 1.
2. **A palette colour nothing matches** (the agent guessed a hex badly). Expected: the trace succeeds, that colour is left out of the document, and a warning names it and the nearest colour the image does have. Test in Task 5.
3. **An outline that leaves the image or crosses itself.** Expected: points are clamped to 0..1, a crossing outline is filled even-odd, and neither throws. Test in Task 1.
4. **A subject that refinement empties** (subject and ground alike). Expected: a refusal that names `--no-refine` and `mask:`, not an empty document. Test in Task 5.
5. **A very small or very thin image** (an icon, a 2000×40 banner). Expected: under 8 px on a side is refused by name; a thin image traces, and `minFeatureMm` is checked to be at least one pixel. Test in Task 5.

---

### Task 1: Fixtures, colour maths and the subject mask (the risk gate)

The spec names subject refinement as the part most likely not to hold up. This task ends with a go/no-go. **If the gate in Step 6 fails after an honest attempt, stop and report the numbers; do not start Task 2.**

**Files:**
- Create: `scripts/make-trace-fixtures.mjs`, `test/fixtures/trace/{flat,blurred,shared}.png`, `test/fixtures/trace/{flat,blurred,shared}.mask.png`, `test/fixtures/trace/cutout.png`
- Create: `src/framework/trace/lab.js`, `src/framework/trace/kmeans.js`, `src/framework/trace/subject.js`
- Test: `test/trace-lab.test.js`, `test/trace-subject.test.js`, `test/helpers/trace-fixtures.js`

**Interfaces — produces:**
- `lab.js`: `rgbToLab(pixels: Pixels): LabImage`, `labOfHex(hex: string): [number, number, number]`, `medianLab(img: LabImage, size = 3): LabImage`, `downscale(pixels: Pixels, maxSide = 1024): Pixels`, `sharpness(pixels: Pixels): Float32Array` (one value a pixel).
- `kmeans.js`: `prng(seed: number): () => number` (mulberry32), `kmeans(points: Float32Array, dim: number, k: number, { seed = 1, rounds = 20 }): { centers: Float32Array, assign: Uint8Array }`.
- `subject.js`: `maskFromOutline(width, height, outline: Frac[]): Mask`, `maskFromPixels(pixels: Pixels): Mask`, `refineSubject(pixels: Pixels, limit: Mask): Mask`, `applyAlpha(mask: Mask, pixels: Pixels): Mask`.
- `test/helpers/trace-fixtures.js`: `loadFixture(name): { pixels: Pixels, truth: Mask }` and `iou(a: Mask, b: Mask): number`, using `pngjs`.

- [ ] **Step 1: Write the fixture script.** `scripts/make-trace-fixtures.mjs` draws, with a fixed PRNG and `pngjs`, at 320×240:
  - `flat`: a red disc (r 60) with a white square (40) inside it and a blue ring round it, on plain grey.
  - `blurred`: an orange/cream/black checker "wing" (an ellipse 200×110, cells 14 px) on a ground that is a smooth green-to-purple gradient plus two soft pale blobs, with ±6 levels of noise on every pixel.
  - `shared`: a black-and-orange striped ellipse on a ground that holds an out-of-focus (box-blurred, radius 9) orange patch touching the ellipse's edge.
  - `cutout`: `flat` with the grey ground at alpha 0.
  - For each, `<name>.mask.png`: white where the subject truly is.

  Run `node scripts/make-trace-fixtures.mjs`; commit the outputs. Running it twice gives identical bytes.

- [ ] **Step 2: Write the failing colour tests** (`test/trace-lab.test.js`):

```js
test("labOfHex matches known values", () => {
  expect(labOfHex("#ffffff")[0]).toBeCloseTo(100, 1);
  const [L, a, b] = labOfHex("#ff0000");
  expect([L, a, b].map((v) => Math.round(v))).toEqual([53, 80, 67]);
});
test("downscale caps the longer side and keeps the ratio", () => {
  const out = downscale(solid(3000, 1500), 1024);
  expect([out.width, out.height]).toEqual([1024, 512]);
});
test("downscale returns the input object when it already fits", () => { /* toBe */ });
test("kmeans is the same twice and separates two clusters", () => { /* two blobs in 3-D, assign splits them, centers equal on a second call */ });
```

- [ ] **Step 3: Run** `npx vitest run test/trace-lab.test.js`. Expected: FAIL, module not found.

- [ ] **Step 4: Implement `lab.js` and `kmeans.js`.** D65 white point, standard sRGB companding. `downscale` is area averaging (box filter), not nearest. `sharpness` is the absolute 4-neighbour Laplacian of luma, box-blurred with radius 5, then `log1p(200·v)`. `kmeans` starts with the k-means++ rule driven by `prng(seed)`; an empty cluster keeps its previous centre.

- [ ] **Step 5: Write the failing subject tests** (`test/trace-subject.test.js`):

```js
test("maskFromOutline fills a triangle, clamps points outside 0..1, fills a bow-tie even-odd", …);
test("applyAlpha clears every pixel under alpha 128", () => {
  const { pixels } = loadFixture("cutout");
  const m = applyAlpha(fullMask(pixels), pixels);
  expect(iou(m, loadFixture("flat").truth)).toBeGreaterThan(0.99);
});
const LOOSE = (truth) => dilate(truth, 18);          // a rough outline: 18 px too generous everywhere
test.each(["flat", "blurred"])("refineSubject recovers %s from a loose limit", (name) => {
  const { pixels, truth } = loadFixture(name);
  expect(iou(refineSubject(pixels, LOOSE(truth)), truth)).toBeGreaterThanOrEqual(0.95);
});
test("refineSubject on shared does not get worse than the limit", () => {
  const { pixels, truth } = loadFixture("shared");
  const limit = LOOSE(truth);
  expect(iou(refineSubject(pixels, limit), truth)).toBeGreaterThanOrEqual(iou(limit, truth));
});
test("refineSubject never returns a pixel outside the limit", …);
test("refineSubject is the same twice", …);
```

- [ ] **Step 6: Implement `subject.js`.** `refineSubject` is the spike's loop, ported:
  1. Features per pixel: `[L, a, b, 12·sharpness]`.
  2. `fg = limit`. Repeat 5 times: fit a 6-component diagonal-covariance Gaussian mixture to the features of `fg` pixels (every 3rd) and one to the rest (every 7th), each started from `kmeans(…, 4, 6, { seed: 1 })` and run 15 EM rounds with a variance floor of 1; score every pixel as `logp_fg − logp_bg`; box-blur the score (radius 3); `fg = score > 0 AND limit`; open with a radius-2 disc; keep the largest 4-connected piece; close with a radius-5 disc; fill holes.
  3. Return `fg`.

  The spike used full covariance (scikit-learn); diagonal is this port's one departure, chosen to keep the code small. **Gate:** Step 5's tests pass. If `blurred` stays under 0.95 with diagonal covariance, try full covariance (4×4, Cholesky) before reporting failure. Record the three IoU numbers in the commit message.

- [ ] **Step 7: Run** `npx vitest run test/trace-lab.test.js test/trace-subject.test.js`. Expected: PASS.

- [ ] **Step 8: Commit** `trace: colour maths, subject mask and refinement, with fixtures`.

---

### Task 2: Palette

**Files:** Create `src/framework/trace/palette.js`. Test `test/trace-palette.test.js`.

**Interfaces:**
- Consumes: `labOfHex`, `rgbToLab` (Task 1), `kmeans` (Task 1).
- Produces: `parseColors(text: string): { colors: TraceColor[] } | { auto: number }`, `autoPalette(lab: LabImage, mask: Mask, n: number): TraceColor[]`, `paletteLab(colors: TraceColor[]): Float32Array` (3 floats a colour).

- [ ] **Step 1: Failing tests:**

```js
test("parses named colours", () => {
  expect(parseColors("orange=#d9692a,cream=#F3E2A8")).toEqual({ colors: [
    { name: "orange", hex: "#d9692a" }, { name: "cream", hex: "#f3e2a8" } ] });
});
test("parses auto:N", () => { expect(parseColors("auto:4")).toEqual({ auto: 4 }); });
test.each([
  ["orange=#d9692a", /2 to 8 colours/],            // one colour
  ["a=#111,a=#222", /"a" is given twice/],
  ["a=#111,b=red", /"red".*#rrggbb/],
  ["a=#111,none=#222", /"none" is reserved/],
  ["auto:1", /auto:2 to auto:8/],
  ["a b=#111,c=#222", /name "a b"/],                // names: /^[a-z][a-z0-9_-]*$/i
])("refuses %s", (text, re) => { expect(() => parseColors(text)).toThrow(re); });
test("autoPalette names c1..cN darkest first and is the same twice", …);   // on the flat fixture, n = 3: three hexes near red, white, blue
```

- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.** Every thrown message starts `trace: --colors `. `autoPalette` runs `kmeans` over the mask's Lab pixels (subsampled to at most 40,000, by stride), converts centres back to hex, sorts by L ascending.
- [ ] **Step 4: Run, expect PASS.**
- [ ] **Step 5: Commit** `trace: palette parsing and auto palette`.

---

### Task 3: The colour map

**Files:** Create `src/framework/trace/label-map.js`. Test `test/trace-label-map.test.js`.

**Interfaces:**
- Consumes: `LabImage`, `Mask`, `paletteLab`.
- Produces:
  - `NONE = 255`
  - `labelPixels(lab: LabImage, mask: Mask, palette: Float32Array): LabelMap`
  - `cleanLabels(map: LabelMap, minFeaturePx: number): LabelMap`
  - `majority(map: LabelMap, size: number, within?: Mask): LabelMap`
  - `regionsOf(map: LabelMap): { ids: Int32Array, regions: Region[] }` where `Region = { id, label, area, widthPx, cx, cy, minX, minY, maxX, maxY }` (pixels; `cx, cy` is a pixel inside the region, the one farthest from its boundary)
  - `absorb(map: LabelMap, ids: Int32Array, regionIds: number[]): LabelMap` — gives each listed region to the neighbour it shares the most boundary with.

**Decisions the spec leaves open:**
- A region's **width** is twice its largest distance to its own boundary, by a 3-4 chamfer distance transform (integer, so the same on every machine), divided by 3.
- Connectivity is 4-neighbour for every label, `NONE` included (the spec's diagonal rule).
- `cleanLabels`: `majority` with window `clamp(odd(minFeaturePx / 2), 3, 9)`, then absorb every region with `widthPx < minFeaturePx`; repeat until nothing changes, at most 8 passes. `NONE` regions are never absorbed and never absorb (a thin subject part goes to a neighbouring colour, or, with no coloured neighbour, to `NONE`). Ties go to the lower label.
- `majority` never changes a `NONE` pixel and never makes a pixel `NONE`: the subject's edge belongs to the mask.

- [ ] **Step 1: Failing tests,** each on a small hand-written map (a helper `mapOf(rows: string[])` where a digit is a label and `.` is `NONE`):

```js
test("labelPixels picks the nearest palette colour and NONE outside the mask", …);
test("regionsOf separates diagonal neighbours", () => {
  expect(regionsOf(mapOf(["0.", ".0"])).regions.filter((r) => r.label === 0)).toHaveLength(2);
});
test("regionsOf reports width 2·r for a disc of radius r, within 1.5 px", …);
test("absorb gives a speck to the neighbour with the longer shared boundary; a tie goes to the lower label", …);
test("cleanLabels removes a 2 px speck and a 2 px-wide bridge at minFeaturePx 4, and keeps a 6 px square", …);
test("cleanLabels leaves no coloured region with widthPx < minFeaturePx", …);   // on labelPixels of the blurred fixture
test("cleanLabels never moves the subject's edge", …);                           // NONE pixels equal before and after, except regions absorbed to NONE
test("cleanLabels is unchanged by a second call", …);
```

- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.** Flood fill with an explicit stack (no recursion). Shared-boundary counts by one scan over horizontal and vertical pixel pairs.
- [ ] **Step 4: Run, expect PASS.**
- [ ] **Step 5: Commit** `trace: colour map labelling and cleaning`.

---

### Task 4: Outlines that tile

**Files:** Create `src/framework/trace/outline.js`. Test `test/trace-outline.test.js`, `test/trace-tiling.test.js`.

**Interfaces:**
- Consumes: `LabelMap`, `NONE`.
- Produces: `traceOutlines(map: LabelMap, smoothPx: number): { shapes: Map<number, Ring[][]>, stats: { chains, points, unsimplified } }`. `shapes.get(label)` is that label's regions; a region is `[outer, ...holes]`; a `Ring` is `[x, y][]` in pixel-corner coordinates (x right, y down), outer counter-clockwise **as seen y-up** (so clockwise in pixel coordinates) and holes the other way, with no repeated closing point. `NONE` has no entry.

**The algorithm** (the tests do not determine it):

1. Walk every edge between two pixels of different labels (the image border counts as `NONE` outside). Each is a unit segment between two pixel corners, with a left label and a right label.
2. A corner is a **junction** when the segments meeting there carry three or more distinct labels, or four segments meet (the diagonal case; pairing there always turns so that same-label diagonal pixels stay apart).
3. From each junction follow each unused segment to the next junction: a **chain**, with one `(left, right)` label pair. Then take every remaining loop as a closed chain, started at its lowest `(y, x)` corner so the result does not depend on scan order.
4. Simplify each chain once: 2 passes of a `[1, 2, 1] / 4` smooth with end points fixed (a closed chain wraps), then Ramer–Douglas–Peucker at `smoothPx` against the smoothed points. A closed chain keeps at least 3 points and its start point.
5. **Crossing check:** put the simplified chains' segments in a uniform grid (cell 8 px) and test pairs from different chains for a proper intersection. Any chain in a crossing pair reverts to its smoothed, unsimplified points; count it in `stats.unsimplified`. One pass; the smoothed chains are within half a pixel of the pixel cracks and are accepted as they are.
6. For each label, link its chains end to end into rings (a chain is used forwards where the label is on its left, reversed where on its right), then nest rings into regions by signed area and one point-in-ring test.

- [ ] **Step 1: Failing unit tests** (`test/trace-outline.test.js`), on `mapOf` maps:

```js
test("one square gives one 4-point ring, counter-clockwise y-up", …);
test("a square with a hole gives one region with one hole", …);
test("two labels side by side share their middle chain, point for point, reversed", …);
test("three labels meeting at a corner give a junction that survives simplification unmoved", …);
test("diagonal pixels of one label are two regions, not one pinched region", …);
test("smoothPx 0 returns the pixel cracks exactly (only collinear points dropped)", …);
test("a large smoothPx never leaves a ring with under 3 points or zero area", …);
```

- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement `traceOutlines`.**
- [ ] **Step 4: Run, expect PASS.**

- [ ] **Step 5: Write the tiling test** (`test/trace-tiling.test.js`). For each of `flat`, `blurred`, `shared` (truth mask as the subject, a 3-colour palette) at `smoothPx` 0.5, 2 and 6:

```js
// (a) every directed segment of every ring has its reverse in exactly one other ring,
//     or lies on the silhouette (the NONE side)
// (b) |sum of the labels' signed areas − silhouette area| < 1e-6 · silhouette area
// (c) Manifold: for each pair of labels, k.polygon-built Shape2D intersect has area < 1e-6 mm²
```

(c) boots the kernel with `bootManifoldKernel` from `src/testing.js` and builds each label's `Shape2D` from its regions; look at `test/vector2d.test.js` for how a region list becomes a `Shape2D`.

- [ ] **Step 6: Run** `npx vitest run test/trace-tiling.test.js`. Expected: PASS. A failure of (a) is a bug in chain reuse, not a tolerance to loosen.
- [ ] **Step 7: Commit** `trace: outlines on the pixel-corner grid, tiling by construction`.

---

### Task 5: Recipe, `traceImage`, the document and the preview

**Files:** Create `src/framework/trace/recipe.js`, `src/framework/trace/preview.js`, `src/framework/trace/index.js`. Test `test/trace-image.test.js`, `test/trace-recipe.test.js`.

**Interfaces:**
- Consumes: everything from Tasks 1–4. Edits are Task 7: here `recipe.edits` must be `[]` or `traceImage` throws `trace: edits need Task 7` — replaced there.
- Produces:
  - `recipe.js`: `normalizeRecipe(input): Recipe` (fills defaults, validates, throws `trace: …`), `RECIPE_VERSION = 1`.
    `Recipe = { format: "partforge-trace", version: 1, source: string, sourceHash: string, colors: TraceColor[] | { auto: number }, subject: "all" | { outline: Frac[], refine: boolean } | { mask: string }, widthMm, minFeatureMm, smoothMm, edits: Edit[] }`.
  - `preview.js`: `fillRings(width, height, layers: { rgb: [number, number, number], regions: Ring[][] }[], { background = [255, 255, 255] }): Pixels`.
  - `index.js`: `traceImage(pixels: Pixels, recipe: Recipe, { maskPixels?: Pixels } = {}): TraceResult` with
    `TraceResult = { document, recipe, preview: Pixels, regions: RegionFact[], palette: { name, hex, share, regions }[], totals: { outlines, points, unsimplified }, warnings: string[], labelMap: LabelMap }`,
    `RegionFact = { id, color: string, areaMm2, widthMm, at: Frac }`, sorted by area, largest first.
    The returned `recipe` has `auto:N` replaced by the colours chosen.

**Rules:**
- Pipeline order is the spec's "How a trace is made", steps 1–8. `mmPerPx = widthMm / width` after the downscale.
- Document coordinates: `x_mm = (x_px − width/2) · mmPerPx`, `y_mm = (height/2 − y_px) · mmPerPx`, rounded to 4 decimals. Shapes are written in palette order as `{ role: "add", regions: [{ outer: { kind: "polygon", points }, holes: [{ kind: "polygon", points }] }] }`. `note` and `source` as in the spec. No `bbox`.
- A colour with no regions is left out and named in a warning: `colour "cream" has no regions and was left out; the nearest colour in the subject is #c9b28a`.
- Warnings (exact conditions): a colour under 1% of the subject; subject boundary lying on the outline for over 20% of its length; over 600 outlines.
- Refusals: image under 8 px on a side; `minFeatureMm` under one pixel (`trace: --min-feature 0.05 is under one pixel (0.08 mm) at --width 80`); an empty subject (`trace: the subject is empty after refinement; pass --no-refine, a closer --subject outline, or mask:<file>`); no colour left at all; a mask whose size differs from the image's.

- [ ] **Step 1: Failing tests** (`test/trace-image.test.js`):

```js
const recipeFor = (extra) => normalizeRecipe({ source: "flat.png", sourceHash: "x", colors: [
  { name: "red", hex: "#e02020" }, { name: "white", hex: "#ffffff" }, { name: "blue", hex: "#2030d0" } ],
  subject: "all-but-ground", widthMm: 80, ...extra });   // helper builds the outline from the truth mask

test("the document validates and has the three shapes in palette order", () => {
  const { document } = traceImage(flat.pixels, recipe);
  expect(() => validateVectorDocument(document, "t")).not.toThrow();   // check the real signature in geometry/vector-format.js
  expect(Object.keys(document.shapes)).toEqual(["red", "white", "blue"]);
  expect(document.units).toBe("mm");
});
test("the document is 80 mm wide scaled by the subject's share of the image, centred, y up", …);
test("the same recipe gives the same JSON twice, and its sha256 is pinned", …);   // pin the hash for `flat`
test("no region is narrower than minFeatureMm", …);
test("a palette colour nothing matches is left out with a warning", …);          // Review Focus 2
test("an emptied subject is refused naming --no-refine and mask:", …);            // Review Focus 4: a plain single-colour image with an outline
test("a 6×6 image is refused; a 2000×40 image traces", …);                        // Review Focus 5
test("minFeatureMm under one pixel is refused with both numbers", …);
test("auto:3 returns the chosen colours in result.recipe", …);
test("the preview has the source's (downscaled) size and only palette colours plus white", …);
test("a mask of another size is refused", …);
```

  And `test/trace-recipe.test.js`: defaults (`minFeatureMm` 1% of width, `smoothMm` half of that); each bad field refused by name; a `version` above 1 refused naming both versions; unknown keys refused.

- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement** `recipe.js`, `preview.js` (even-odd scanline fill over all of a region's rings), `index.js`.
- [ ] **Step 4: Run, expect PASS.**
- [ ] **Step 5: Commit** `trace: traceImage, the recipe, the document and the preview`.

---

### Task 6: The `trace` verb

**Files:** Create `bin/trace-cli.js`. Modify `bin/cli.js` (the `USAGE` string at line 47 and the verb table: add `trace` and `trace-edit`, each a dynamic `import("./trace-cli.js")`). Test `test/cli-trace.test.js`.

**Interfaces:**
- Consumes: `traceImage`, `normalizeRecipe`, `parseColors`.
- Produces: `runTrace(args: string[]): Promise<void>` and, for Task 8, `writeTrace(base: string, result: TraceResult, { json: boolean }): void` and `readTrace(base: string): { recipe, pixels, maskPixels? }`.

**Behaviour:**
- `partforge trace <image.png> --out <base> --colors … [--subject all|<x,y:x,y:…>|mask:<file>] [--no-refine] [--width mm] [--min-feature mm] [--smooth mm] [--preview-overlay] [--json]`
- `partforge trace --recipe <base>.trace.json [--reset] [--accept-source] [any option above, which overrides the recipe's value]`
- Writes `<base>.vector.json`, `<base>.trace.json`, `<base>.trace.png`. `--out` is required for a first trace, as `ingest` requires it.
- `source` in the recipe is the image's path relative to the recipe's folder. `sourceHash` is `sha256:` + the hex digest of the image file's bytes.
- A non-PNG input is refused with `ingest`'s wording for images that cannot be converted without a browser (see `bin/cli.js` near line 666), naming the file.
- An existing recipe keeps its `edits` unless `--reset`.
- Human output: the palette table, the first 40 regions, totals, warnings (`warning: …` on stderr). With `--json`, stdout is one JSON object `{ files, palette, regions, totals, warnings, recipe }` and nothing else; a failure follows the CLI's existing crash contract (see the comment above `patternRef` in `bin/cli.js`).
- `--preview-overlay` also writes `<base>.trace.overlay.png`: the source at 40% over white with region boundaries drawn 1 px in each region's colour.

- [ ] **Step 1: Failing tests** (`test/cli-trace.test.js`), with the `cli(...)` helper and temp-dir pattern from `test/cli-ingest.test.js`:

```js
test("writes the three files and the document loads", …);            // flat.png, 3 colours, --subject all
test("--json prints one object and nothing else on stdout", …);
test("a JPEG is refused naming the file and PNG", …);
test("--recipe makes the same three files again, byte for byte", …);
test("--recipe with a changed source is refused; --accept-source takes it and updates the hash", …);
test("--recipe --width 40 halves the document's coordinates and keeps the edits list", …);
test("a bad --subject point is refused naming the point", …);        // "0.5,1.7" is clamped, "0.5;0.2" is refused
test("--out is required", …);
```

- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.** Decode with `pngjs` (`PNG.sync.read`), which already gives 8-bit RGBA for palette, grey and 16-bit files. Parse flags with the `parse` helper `ingest` uses.
- [ ] **Step 4: Run** `npx vitest run test/cli-trace.test.js test/cli.test.js`. Expected: PASS.
- [ ] **Step 5: Commit** `trace: the partforge trace verb`.

---

### Task 7: Edits

**Files:** Create `src/framework/trace/edits.js`. Modify `src/framework/trace/index.js` (apply edits at step 6; add `skipped` to the result), `src/framework/trace/recipe.js` (validate each edit). Test `test/trace-edits.test.js`.

**Interfaces:**
- Consumes: `LabelMap`, `regionsOf`, `absorb`, `majority`, `maskFromOutline`.
- Produces:
  - `Edit` is one of
    `{ op: "recolor", at: Frac, to: string } | { op: "recolor", within: Frac[], to: string }`,
    `{ op: "erase", at } | { op: "erase", within }`,
    `{ op: "fill", at, to } | { op: "fill", within, to }`,
    `{ op: "despeckle", belowMm: number, color?: string }`,
    `{ op: "smooth", byMm: number, within?: Frac[] }`,
    `{ op: "merge", from: string, to: string }`.
  - `applyEdit(map: LabelMap, edit: Edit, ctx: { colors: TraceColor[], mmPerPx: number, alpha: Mask }): { map: LabelMap, changed: number }` — `changed` is the pixel count; 0 means skipped.
  - `validateEdit(edit, colors): void` (throws `trace: edit …`).
  - `TraceResult.skipped: { index: number, edit: Edit, reason: string }[]`.

**Rules:**
- `at` picks the 4-connected region under that pixel. `within` acts on pixels inside the outline.
- `recolor` and `erase` change coloured pixels only. `at` on a `NONE` pixel: skipped with reason `nothing there; use fill`. (The CLI in Task 8 refuses it up front; replay skips.)
- `fill` changes `NONE` pixels only: with `at`, the `NONE` region under the point, refused if that region touches the image border (it is the outside, not a hole) — skipped with reason `that is the outside, not a hole; use within`. `fill` never sets a pixel whose alpha is under 128 (`ctx.alpha`).
- `despeckle`: `absorb` every coloured region (of `color`, or all) with `widthPx < belowMm / mmPerPx`.
- `smooth`: `majority` with window `clamp(odd(byMm / mmPerPx), 3, 15)`, inside `within` if given.
- `merge`: every pixel of `from` becomes `to`; `from === to` is refused.
- Edits run after cleaning and are **not** cleaned again: an agent that recolours a small spot keeps it.
- `undo` is not an `Edit`; it is the CLI removing the last entry.

- [ ] **Step 1: Failing tests,** on `mapOf` maps, one or more per row of the spec's edit table, plus:

```js
test("recolor at a point changes that region only", …);
test("recolor within an outline splits a region", …);
test("erase at a NONE pixel is skipped with 'use fill'", …);
test("fill at a hole fills it; fill at the outside is skipped", …);
test("fill never sets a transparent pixel", …);
test("despeckle with a colour leaves other colours' specks", …);
test("merge leaves no pixel of `from`", …);
test("an unknown colour name is refused naming the palette", …);
test("traceImage replays edits in order, reports a skipped edit and keeps it in the recipe", …);
test("after every edit kind the tiling checks (a) and (b) of Task 4 still hold", …);
test("a recolour survives a re-trace at another minFeatureMm", …);
```

- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npx vitest run test/trace-edits.test.js test/trace-image.test.js`. Expected: PASS.
- [ ] **Step 5: Commit** `trace: edits on the colour map, replayed from the recipe`.

---

### Task 8: The `trace-edit` verb

**Files:** Modify `bin/trace-cli.js`. Test `test/cli-trace-edit.test.js`.

**Interfaces:** consumes `readTrace`, `writeTrace`, `validateEdit`, `traceImage`. Produces `runTraceEdit(args): Promise<void>`.

**Behaviour:**
- `partforge trace-edit <base> <op> [--at x,y] [--within x,y:x,y:…] [--to name] [--from name] [--below mm] [--by mm] [--color name] [--json]`; `<op>` is one of `recolor erase fill despeckle smooth merge undo`.
- Appends the edit to the recipe (or drops the last one for `undo`), runs `traceImage`, and rewrites the three files — but only if the edit was not skipped. A skipped new edit exits 1 with its reason and leaves all three files untouched.
- Prints `changed: N px; regions: A → B` and then the same report as `trace`.
- `undo` with no edits is refused: `trace-edit: nothing to undo`.
- A wrong or missing flag for the op is refused naming the op and the flags it takes.

- [ ] **Step 1: Failing tests:**

```js
test("recolor --at changes the document and adds one entry to the recipe", …);
test("undo restores the previous three files byte for byte", …);
test("a skipped edit exits 1 and leaves the files untouched", …);
test("undo with no edits is refused", …);
test("recolor without --to is refused naming recolor's flags", …);
test("--json prints one object with changed, regionsBefore, regionsAfter", …);
```

- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect PASS.**
- [ ] **Step 5: Commit** `trace: the partforge trace-edit verb`.

---

### Task 9: The published entry, layering and the outline budget

**Files:** Create `src/trace.js`, `types/trace.d.ts`, `scripts/time-trace-outlines.mjs`. Modify `package.json` (`exports["./trace"]`, shaped like `./ingest` at line 58), `test/worker-layering.test.js`, `src/framework/trace/index.js` (the warning threshold). Test `test/trace-entry.test.js`.

**Interfaces:** `partforge/trace` exports `traceImage`, `normalizeRecipe`, `parseColors`, `applyEdit`, `validateEdit`, `NONE`, `RECIPE_VERSION`.

- [ ] **Step 1: Failing tests.** `test/trace-entry.test.js` walks the import closure of `src/trace.js` (copy the walker from `test/oracle-entry.test.js`) and asserts every file is under `src/framework/trace/` or is `src/framework/geometry/js-math.js`, and that none contains `document`, `window`, `node:`, `Math.random`, `Date.now` or `Math.hypot` outside comments. In `test/worker-layering.test.js`, add a test beside the `ingest` one (line 59) that the worker closure reaches nothing under `src/framework/trace/`.
- [ ] **Step 2: Run, expect FAIL** (no `src/trace.js`).
- [ ] **Step 3: Add the entry, the export and the types.** Run `npm run typecheck`.
- [ ] **Step 4: Measure the outline budget.** `scripts/time-trace-outlines.mjs` builds a synthetic colour map (a checker of discs) sized to give about 200, 600 and 2,000 outlines over three colours, traces it, and times `k.vector2d` + `extrude` for each colour on Manifold (and on OCCT in a second process: the two kernels must not boot in one). Print a table. Set the "many outlines" warning in `index.js` to the largest count whose whole-part Manifold build stays under 2 s on this machine, rounded down to a hundred; if that is not 600, change the spec's number and the test in Task 5 to match. Put the table in the commit message.
- [ ] **Step 5: Run** `npx vitest run test/trace-entry.test.js test/worker-layering.test.js && npm run typecheck`. Expected: PASS.
- [ ] **Step 6: Commit** `trace: partforge/trace entry, layering guards, outline budget measured`.

---

### Task 10: The guide, the reference part and the version

**Files:** Modify `docs/AUTHORING-PARTS.md`, `docs/ERROR-PATTERNS.md`, `AGENTS.md`, `docs/REFERENCE-PARTS.md`, `package.json`, `.github/workflows/ci.yml` only if a page is added (none is). Create `src/parts/traced-badge.js`, `src/parts/assets/traced-badge.png`, `src/parts/assets/traced-badge.trace.json`, `src/parts/assets/traced-badge.vector.json`. Test `test/traced-badge.test.js`.

- [ ] **Step 1: Draw the reference image.** Add a fourth drawing to `scripts/make-trace-fixtures.mjs` that writes `src/parts/assets/traced-badge.png` (480×480): a three-colour leaf-and-ring emblem on a soft two-tone ground. Trace it with the CLI: `--colors green=…,cream=…,dark=… --subject <a rough 8-point outline> --width 60 --min-feature 0.8`. Commit the image and all outputs except the preview PNG.

- [ ] **Step 2: Failing test** (`test/traced-badge.test.js`): `partforge lint` on the part has no errors; `measure` reports four sub-parts (a base and three colours), all watertight; no two colour sub-parts overlap (`assemblyOverlaps`); re-running `partforge trace --recipe` on a copy of the assets gives the committed `vector.json` byte for byte.

- [ ] **Step 3: Write `src/parts/traced-badge.js`.** `vectors: { badge: new URL("./assets/traced-badge.vector.json", import.meta.url) }`; params `size` (30–120, default 60), `base_t`, `color_t`; `derive` gives `s = size / 60`; the base is `k.vector2d("badge").scale(d.s).offset(1.2).extrude({ h: p.base_t })`; each colour is `k.vector2d("badge", { shape }).scale(d.s).extrude({ h: p.color_t }).translate([0, 0, p.base_t])`, with a `display.color` equal to its palette hex. Read `src/parts/emblem.js` first for the sub-part and `vectors` conventions. No demo page.

- [ ] **Step 4: Run** `npx vitest run test/traced-badge.test.js`. Expected: PASS.

- [ ] **Step 5: Write the guide.** In `docs/AUTHORING-PARTS.md`, under "Getting files into a part", add "Tracing a photo into colour regions". It leads with the rule: **never write the outlines of a photo by hand; trace it.** Then: the two commands with one worked example each; how to choose colours, a subject outline and `--min-feature` (two nozzle widths); reading the preview and the region list; the edit table; using the shapes in a part (one sub-part per colour, `{ shape }` with no size, one `.scale` factor for all); the limits from the spec. Add the same rule in one line to the "`pathProfile` or an authored vector file?" paragraph (near line 801). In `docs/ERROR-PATTERNS.md`, add one `##` entry per refusal a user is likely to hit: the empty subject, the changed source, `--min-feature` under a pixel, a non-PNG input. In `AGENTS.md`: the `trace`/`trace-edit` lines in the CLI block, a `src/framework/trace/` paragraph in Architecture, and `traced-badge.js` in the parts list (change "twenty-nine" to match). Add the part to `docs/REFERENCE-PARTS.md`.

- [ ] **Step 6: Bump `package.json` to `0.221.0`.**

- [ ] **Step 7: Run everything.** `npm run lint && npm run typecheck && npm test`. Expected: PASS. If `test/domain-index.test.js` or a docs-parity test fails, run the generator it names and commit its output.

- [ ] **Step 8: Commit** `0.221.0: partforge trace — a photo to colour regions that tile`.

---

## After the plan

- partforge-cloud: expose `trace` and `trace-edit` as agent tools, and convert an uploaded image to PNG first. A separate PR there, after 0.221.0 is on npm.
- Follow-ups the spec names and this plan does not build: curve fitting on shared chains; a panel control; a segmentation model behind `mask:`; mapping a sketch annotation on the 3D part to image fractions.
