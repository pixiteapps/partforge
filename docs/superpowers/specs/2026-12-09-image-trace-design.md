# Image trace: a photo to colour regions

Date: 2026-12-09. Direction approved by Scott the same day; this text is not yet reviewed.
Branch: `claude/busy-easley-271eda`, from `main` at 0.218.2 (`2b1ab78b`).
Adds to "Getting files into a part" (`docs/AUTHORING-PARTS.md`) and writes the format in
`docs/VECTOR-FORMAT.md`. It changes neither.

## Why

Scott gave the cloud agent a photo of a butterfly and asked for a set of `Shape2D`
outlines, one per colour, to extrude and print with a different filament each. The agent
wrote the contours by hand and the result was poor.

That is the expected result. The research on vectorization (StarVector, VectorArk) finds
that a tracer follows a photo's shapes and colours reliably, and that paths written by a
model are compact but do not follow the image. The tools that make multi-colour prints
from pictures (Kromacut, AutoForge) all reduce the picture to a few colours with image
processing and build geometry from that.

A spike on the same photo (2026-12-09, a throwaway Python script) showed two things:

- With three colours chosen first and a smallest-region size, the wing pattern traces
  cleanly: about 310 outlines at a fine setting, about 195 at a coarse one.
- The hard part is the subject, not the colours. A trace of the whole photo spent its
  colours on the blurred background. A box round the butterfly let pale background in. A
  rough outline of 15 points, which an agent can give, was enough.

So the agent makes the choices (which colours, how much detail, where the subject is, what
to change) and a tool does the pixels.

## Goals

1. One command turns a PNG into a `partforge-vector` document with one named shape per
   colour, which `k.vector2d` reads today with no change.
2. The colours tile. Two colours that touch share the same boundary points, so extruded
   bodies neither overlap nor leave a gap.
3. The agent controls the result with a few plain inputs: a palette, a detail level, a
   subject.
4. The agent can check its own work: each run writes a flat-colour preview image and a
   list of the regions.
5. The agent can edit a trace with named operations (recolour, erase, fill, despeckle,
   smooth), and the colours still tile afterwards.
6. A trace can be made again. A small recipe file records the inputs and the edits, and
   the same recipe gives the same bytes on every machine.
7. It runs with no browser and no new dependency: in the CLI, in the cloud's sandbox and
   in a browser tab.

## Non-goals

- A segmentation model. The subject comes from the agent's outline or from a mask file
  the host supplies (see "Subject"). A model can later produce that mask without a change
  here.
- Curves. Version 1 writes polygons. Fitting arcs and cubics is a follow-up
  (`simplifyProfile` already refits a contour, but run per shape it would break goal 2).
- Shading by layer height (what HueForge does). This is flat regions of solid colour.
- A panel control where a user drops a photo and gets a trace. Version 1 is for the agent
  and the CLI. The functions are written so a panel can call them later.
- JPEG and WebP input from the CLI. `partforge ingest` cannot convert them without a
  browser today, and this does not change that. The host converts to PNG first, as the
  Image control does.
- Any change to `k.vector2d`, the kernel, lint or the oracle.

## Anti-goals

- Vector outlines as the thing that is edited. An edit to one colour's outline would
  break its fit with its neighbours. Edits change the colour map and the outlines are
  made again.
- A trace that depends on the machine. No `Math.random`, no clock, no platform maths
  (`hypot3` from `geometry/js-math.js` where a hypotenuse is needed).

## What the agent does

```bash
npx partforge trace butterfly.png --out src/parts/assets/butterfly \
  --colors orange=#d9692a,cream=#f3e2a8,black=#17120f \
  --subject 0.26,0.17:0.51,0.02:0.94,0.16:0.92,0.37:0.79,0.61:0.53,0.71:0.12,0.60 \
  --width 80 --min-feature 0.8
```

It writes three files and prints the region list:

| File | What it is |
|---|---|
| `butterfly.vector.json` | The `partforge-vector` document. Shapes `orange`, `cream`, `black`, and `silhouette` (all of them as one). |
| `butterfly.trace.json` | The recipe: source file name, every input, the edit list. |
| `butterfly.trace.png` | The preview: the regions in flat colour, at the source's size. |

The agent looks at the preview beside the photo. If it is wrong, it runs the command again
with other inputs, or edits:

```bash
npx partforge trace-edit src/parts/assets/butterfly recolor --at 0.71,0.33 --to orange
npx partforge trace-edit src/parts/assets/butterfly despeckle --below 1.5
npx partforge trace-edit src/parts/assets/butterfly undo
```

The part then uses the shapes like any vector file:

```js
vectors: { wings: new URL("./assets/butterfly.vector.json", import.meta.url) },
build: (k, p) => k.vector2d("wings", { shape: "black" }).extrude({ h: p.t }),
```

with one sub-part per colour, each with its own `display` colour.

## Inputs

**Palette** (`--colors`). Either named colours, `name=#rrggbb,…` (2 to 8), or `auto:N`,
which picks N colours from the subject's pixels. A name becomes the shape's name, so it
must be a valid shape name and unique. With `auto:N` the shapes are named `c1`…`cN`,
darkest first, and the chosen colours are printed and stored in the recipe so the agent
can rename them in a second run.

**Subject** (`--subject`). One of:

- `all`: the whole image.
- An outline: points as fractions of the image's width and height, origin at the top
  left, as the agent sees the image. Fractions hold whatever size the agent's copy of the
  image was. At least 3 points.
- `mask:<file.png>`: a PNG of the same size; a pixel lighter than mid-grey is subject.

With an outline the tool refines the edge unless `--no-refine` is passed (see "Subject
refinement"). `all` and a mask are used as given.

**Size** (`--width`, mm; default 100). The document is written in millimetres at this
width, centred on the origin, y up. See "The document" for why it is not artwork units.

**Detail** (`--min-feature`, mm; default 1% of the width). No region and no neck of a
region is kept narrower than this. It is stated in millimetres at the stated width because
the real limit is the nozzle: 0.8 mm is two lines of a 0.4 mm nozzle. `--smooth` (mm,
default half of `--min-feature`) sets how far a boundary may move when it is straightened.

Every option an agent passes wrongly is refused by name with the value it got and the
values it may give, as `ingest` does.

## How a trace is made

The whole pipeline is pure functions over `{ width, height, data }` (RGBA bytes). The CLI
decodes and encodes PNG with `pngjs`; a browser caller passes pixels from a canvas.

1. **Scale.** An image wider or taller than 1024 px is reduced to 1024 by area averaging.
   All later sizes are in these pixels; `mmPerPx = width / imageWidth`.
2. **Subject.** Make the subject mask (below).
3. **Smooth the colours.** A 3×3 median on each channel in CIE Lab, to remove sensor noise
   without moving edges.
4. **Label.** Each subject pixel gets the palette colour nearest to it in Lab. Pixels
   outside the subject get the label "none". This is the **colour map**: one byte a pixel.
5. **Clean.** Remove what is narrower than `--min-feature`. Each colour is opened by a
   disc that wide: what the disc can reach from inside the colour's own region is kept,
   and the rest (specks, necks, slivers along an edge) takes the colour of the nearest
   kept pixel. Repeat until nothing changes (at most 8 passes). A part of the subject too
   thin for any colour leaves the subject. A majority filter was the first design; an
   opening removes a neck as well as a speck and gives the same map when run twice.
6. **Apply the edits** from the recipe, in order (see "Edits").
7. **Trace** the colour map to outlines (see "Tiling").
8. **Write** the document, the recipe and the preview. The preview is drawn from the
   outlines, not from the colour map, so it shows what the part will get.

`auto:N` runs before step 4: k-means in Lab over the subject's pixels, started from the
k-means++ rule with a fixed seed and a small fixed PRNG, 20 rounds.

### Subject refinement

The outline an agent gives is rough: it cuts corners and includes background near the
edge. Refinement keeps the outline as a hard outer limit and removes background inside it.

The spike did this with two colour models, one for pixels inside the outline and one for
pixels outside, each a mixture of 6 Gaussians over Lab plus a local sharpness value (a
blurred background is the common case in a photo of a small subject). Each pixel inside
goes to the model that explains it better; the result is smoothed, the largest connected
piece is kept and its holes are filled; then the models are fitted again. Five rounds.

That is what version 1 ports. It is the part of this design with the most risk: the spike
ran it on one photo. The plan's first task is to port it and run it on the test images
below before anything else is built on it. If it does not hold up, the fallback is
`--no-refine` as the default, with the agent giving a closer outline and using `erase`.

### Tiling

Outlines are traced on the grid of pixel corners, not through pixel centres, so a boundary
between two labels is one chain of points that both labels use.

1. Find the **junctions**: pixel corners where three or four different labels meet (the
   "none" label counts).
2. Follow each boundary from junction to junction. Each **chain** separates exactly two
   labels. A boundary with no junction is a closed chain.
3. Simplify each chain once: smooth it (junctions fixed), then drop points while the chain
   stays within `--smooth` of the smoothed one (Ramer–Douglas–Peucker). A closed chain
   keeps at least 3 points. The four corners of the image are fixed like junctions.
4. Build each label's regions from its chains, outer rings counter-clockwise and holes
   clockwise. Both neighbours get the same points, one of them in reverse order.

Because a chain is simplified once and used twice, two colours meet exactly, at any
`--smooth`. A simplification that makes two chains cross, flattens a ring to nothing,
turns one inside out or carries a hole out of its ring is undone for the chains involved
(they keep their smoothed points, or failing that the pixel edges), and the count of such
chains is printed.

The diagonal case, where two pixels of one label touch only at a corner, is always read as
not connected, for every label. That keeps a region from pinching to zero width.

### The document

```json
{
  "format": "partforge-vector",
  "version": 1,
  "units": "mm",
  "note": "Traced from butterfly.png by partforge trace. Edit with trace-edit, not by hand: see butterfly.trace.json.",
  "source": "butterfly.png",
  "shapes": {
    "silhouette": { "role": "add", "regions": [] },
    "orange": { "role": "add", "regions": [ { "outer": { "kind": "polygon", "points": [] }, "holes": [] } ] },
    "cream":  { "role": "add", "regions": [] },
    "black":  { "role": "add", "regions": [] }
  }
}
```

- `units: "mm"`, not `"artwork"`. A part fetches each colour with `{ shape }`, and a size
  option on a `{ shape }` call scales that shape against its own bounding box
  (`VECTOR-FORMAT.md` §3, `vector-mm-shapes-misscaled`). In artwork units a size is
  required on every call, so the colours would come out at different scales. In
  millimetres they place as written, in one frame.
- To change the size from a parameter, a part scales every fetched shape by the same
  factor about the origin: `k.vector2d("wings", { shape: "black" }).scale(p.width / 80)`.
  `Shape2D.scale` exists (`shape2d.js`), and one factor about one centre keeps the frame.
- The document also holds a shape named `silhouette`: every colour taken as one, the
  subject's outline. It is built from the same chains as the colours, so its points are
  the colours' own outer points. A part fetches it for the base plate under the colours:
  `k.vector2d("wings", { shape: "silhouette" })`. A part must not get the base by calling
  `k.vector2d("wings")` with no `shape`: that unions every shape, and the 2-D union
  (paper.js) is slow and not exact on shapes that share whole edges (measured on the
  test images: the union came out 0.5% short of the colours' sum). `silhouette` and
  `none` are not allowed as colour names.
- A colour with no pixels left is left out of the document, because the loader refuses a
  shape with no regions (`vector-format.js`). The run names it in a warning, since a
  part's `{ shape }` call for it will now fail (`vector-unknown-shape`). A trace that
  leaves no colour at all is refused.

## The recipe

`<name>.trace.json` is the source of truth. The other two files are made from it and the
source image, and can be deleted and made again (`partforge trace --recipe <file>`).

```json
{
  "format": "partforge-trace",
  "version": 1,
  "source": "butterfly.png",
  "sourceHash": "sha256:…",
  "colors": [ { "name": "orange", "hex": "#d9692a" } ],
  "subject": { "outline": [[0.26, 0.17]], "refine": true },
  "widthMm": 80,
  "minFeatureMm": 0.8,
  "smoothMm": 0.4,
  "edits": [ { "op": "recolor", "at": [0.71, 0.33], "to": "orange" } ]
}
```

- `source` is a path relative to the recipe. `sourceHash` is checked: a source that
  changed is refused by name, with `--accept-source` to take the new one.
- `trace` on an existing recipe keeps its `edits` unless `--reset` is passed, and replays
  them on the new colour map. An edit that now finds nothing to change (its point is
  outside the subject, its region is already that colour) is skipped and reported. It
  stays in the list.

## Edits

Every edit is one entry in `edits`, changes the colour map at step 6, and is followed by a
full re-trace. So goal 2 holds after any edit, with no special case.

Places are given the same way as the subject: fractions of the image, origin top left. A
**region** is one connected area of one colour in the cleaned colour map.

| Op | Inputs | What it does |
|---|---|---|
| `recolor` | `at` or `within`, `to` | Gives the region under the point, or every pixel inside the outline, the colour `to`. |
| `erase` | `at` or `within` | The same, to "none": removes it from the subject. |
| `fill` | `at` or `within`, `to` | For "none" pixels only: fills a hole or adds to the subject. |
| `despeckle` | `below` (mm), `color?` | Gives every region narrower than `below` to its neighbour, for one colour or all. |
| `smooth` | `by` (mm), `within?` | A stronger majority filter over the whole map or inside an outline. |
| `merge` | `from`, `to` | Every pixel of colour `from` becomes `to`. `from` leaves the document (see "The document"). |
| `undo` | none | Removes the last entry. |

`recolor`, `erase` and `fill` with `at` act on one region; with `within` on pixels, so an
agent can split a region by drawing across it. `at` on a "none" pixel is refused for
`recolor` and `erase`, naming `fill`.

The CLI verb is `trace-edit <name> <op> …`. It prints what changed (pixels, regions before
and after) and the new region list, and rewrites the three files.

This vocabulary fits sketch mode. A user circles a spot; the annotation payload gives the
agent a place; the agent passes it as `within`. Mapping an annotation on the 3D part back
to image fractions is the host's work and is not in this design.

## What the agent reads back

Each run prints, and `--json` writes as data:

- The palette, with each colour's share of the subject and its region count.
- The regions: id, colour, area (mm²), narrowest width (mm), centre (fractions), sorted
  largest first, the first 40. An id holds for one run only; edits take places, not ids.
- Totals: outlines, points, and the chains that could not be simplified.
- Warnings: a colour that got under 1% of the subject; a subject that touches the
  outline's edge along more than 20% of its boundary (the outline was probably too
  tight); more than 2,000 outlines (see "Limits").

The preview PNG is the visual check. `--preview-overlay` also draws the region boundaries
over the dimmed source, which shows where the trace left the photo.

## Where the code goes

`src/framework/trace/`, published as `partforge/trace`. It imports no DOM, no `node:`, no
three.js and no paper.js, and nothing in the worker graph imports it
(`test/worker-layering.test.js` gets a line for it). It is not a kernel op and not a
domain: nothing in a part's build calls it.

| Module | Holds |
|---|---|
| `lab.js` | sRGB ↔ Lab, the median filter. |
| `kmeans.js` | The seeded PRNG and k-means. |
| `palette.js` | Parsing a palette, nearest colour, `auto:N`. |
| `subject.js` | Outline to mask, mask input, refinement. |
| `label-map.js` | Labelling, cleaning, connected regions, region facts. |
| `edits.js` | The edit ops, pure: colour map in, colour map out. |
| `outline.js` | Junctions, chains, simplification, rings. |
| `preview.js` | Filling the outlines into pixels for the preview. |
| `recipe.js` | The recipe's schema, validation. |
| `index.js` | `traceImage(pixels, recipe)` → `{ document, regions, preview, warnings }`. |

`bin/cli.js` gains `trace` and `trace-edit` (in `bin/trace-cli.js`), which read and write
files and call `traceImage`. In the recipe an edit's `below` and `by` are stored as
`belowMm` and `byMm`. `ingest/registry.js` is not changed: a trace is not a drop target yet.

`docs/AUTHORING-PARTS.md` gets a section under "Getting files into a part" that leads with
the rule for agents: never write the outlines of a photo by hand; trace it. A reference
part, `src/parts/traced-badge.js`, shows a three-colour trace as three sub-parts on a
base, with its source image, recipe and document under `src/parts/assets/`. It needs an
image we own; the butterfly photo is someone else's and is not committed.

partforge-cloud exposes the two verbs to its agent as tools and converts an uploaded
image to PNG before the call. That is a separate change in that repository, after this
ships.

## Limits

- A trace with many outlines makes a slow part: each `k.vector2d` call builds every
  region. The spike's fine setting gave about 310 outlines and 4,000 points for three
  colours. Measured (`scripts/time-trace-outlines.mjs`), `k.vector2d` and an extrude for every
  colour and the silhouette: 0.03 s at 200 outlines, 0.05 s at 600 and 0.4 s at 2,000 on
  Manifold (1 s at 5,000); 0.25 s, 0.45 s and 2.8 s on OCCT. The warning is at 2,000,
  where a STEP export starts to take seconds.
- Polygons only. At 1024 px across an 80 mm part a pixel is 0.08 mm, so a simplified
  polygon is well under what a nozzle shows. On a large part cut by laser the facets may
  show; that is what the curves follow-up is for.
- Refinement assumes the background differs from the subject in colour or in focus. A
  subject on a background of its own colours needs a mask or `erase`.

## Tests

- **Tiling** (`test/trace-tiling.test.js`): for traces of the test images at three detail
  levels, every chain appears in exactly two labels' rings; the sum of the colours' areas
  equals the silhouette's area; the intersection of any two colours has zero area
  (through `Shape2D` on Manifold).
- **Determinism**: the same recipe gives the same bytes twice, and the bytes are pinned by
  hash for one small image.
- **Edits**: each op on a small hand-made colour map, compared with the expected map;
  replay after a re-trace; a skipped edit is reported and kept; `undo`.
- **Detail**: no region in the output is narrower than `--min-feature`.
- **Refusals**: every bad option, a changed source, a mask of the wrong size.
- **Layering**: `partforge/trace`'s import closure has no DOM, `node:`, three or paper.
- **The document loads**: `validateVectorDocument` accepts every trace the tests make.
- **Test images**: three small PNGs made for the tests and committed (flat shapes on a
  plain ground; a subject on a blurred gradient; a subject with a colour it shares with
  the ground). They are drawn by a script, so there is no question of rights.

## Open items

Two were closed against the code on 2026-12-09 and are now in "The document": a part can
scale a fetched shape (`Shape2D.scale`), and the loader refuses a shape with no regions.

1. `partforge-vector` §7 says painting order is not modelled. A trace does not need it,
   since the colours do not overlap. Stated here so a reviewer does not look for it.

## Order of work

1. Port subject refinement and run it on the test images (the risk; see above).
2. Labelling, cleaning and tracing with tiling; the document; the tiling tests.
3. The `trace` verb, the recipe, the preview and the region list.
4. The edits and `trace-edit`.
5. The guide section and the reference part.
6. Version bump in the same PR.
