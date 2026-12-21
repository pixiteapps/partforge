// The profile drawer: each profile sheet measure(..., { profileSheets: true }) captures
// (profile-sheets.js) drawn as a flat PNG, so an agent can look at a profile's outline,
// corners, gaps and overlaps before it judges the 3-D part. The `inspect` job loads this
// LAZILY (jobs.js, `profileDrawings: true`); it is DOM-free, three-free and node:-free
// like the rest of the oracle, and imports nothing that reaches paper.js — curves are
// flattened by geometry/profile.js, a pure leaf.
//
// What a drawing shows, on white, y up, the sheet's bbox fitted with a 6 % margin:
//   - a light grid (the smallest of 1, 5, 10, 50 mm — then 100, 500, … — giving at most
//     40 lines across), with darker axes through the origin when it is in view;
//   - each shape in its own colour, filled at 20 % and outlined 2 px, a 4 px dot on
//     every corner in a white ring drawn under every outline;
//   - the area two shapes share filled solid red;
//   - for each pair that does not overlap, a red line between the closest points and the
//     distance beside it (gapLabel: "0.30 mm", named by its pair on a sheet of more than
//     two shapes);
//   - a scale bar one grid step long, bottom left;
//   - "N pair(s) not measured" at the top left when the sheet lists unmeasured pairs, and
//     "N shape(s) not drawn" (under it, when both) when it lists dropped shapes.
import { tessellateContour } from "../../geometry/profile.js";
import { encodePng } from "./png.js";
import { createRaster, rgb, fillRings, strokePolyline, fillDisc, fillRect, drawText, textSize } from "./raster.js";

const SHAPE_COLOURS = ["#2563eb", "#d97706", "#059669", "#7c3aed", "#db2777", "#475569"].map(rgb);
const RED = rgb("#dc2626");
const INK = rgb("#111827");
const WHITE = [255, 255, 255];
const GRID = rgb("#e5e7eb");
const AXIS = rgb("#9ca3af");
const MARGIN = 0.06;
export const MAX_GRID_LINES = 40;
const CIRCLE_SEGS = 96;
const SHAPE_FILL_ALPHA = 0.2;
const OUTLINE_PX = 2;
const CORNER_DOT_PX = 4;
const GAP_LINE_PX = 2;
const DEFAULT_SIZE = 1024;
// The most characters one drawing's data URL may run to: partforge-cloud's cap for one
// inline image. A drawing that would pass it is drawn again at three quarters the size,
// down to MIN_SIZE, so a dense sheet comes back smaller rather than not at all.
const MAX_IMAGE_CHARS = 200_000;
const MIN_SIZE = 256;

// The grid step: the smallest of 1, 5, 10, 50, 100, 500, … mm (1 or 5 times a power of
// ten) that puts at most MAX_GRID_LINES lines across a view `spanMm` wide. Started one
// decade under log10 of the span's need, so it takes a few tries for any finite span.
// Powers of ten are built by multiplying, exact up to 1e22 (beyond, a step one ulp off is
// harmless: the check below is what bounds the count).
export function gridStep(spanMm) {
  const need = spanMm / MAX_GRID_LINES;
  if (!(need > 1)) return 1;
  const j0 = Math.max(0, Math.floor(Math.log10(need)) - 1);
  let p = 1;
  for (let j = 0; j < j0; j++) p *= 10;
  for (;;) {
    for (const step of [p, 5 * p]) if (spanMm / step <= MAX_GRID_LINES) return step;
    p *= 10;
  }
}

// Grid lines `k * step` from k = ceil(lo / step) while they stay <= hi: at most
// MAX_GRID_LINES + 1 by gridStep, and none at all past GRID_LINE_CAP — far from the origin
// a step can be below a double's resolution, where k + 1 is k and the lines never end.
const GRID_LINE_CAP = 4 * MAX_GRID_LINES;
function gridLines(lo, hi, step) {
  const k0 = Math.ceil(lo / step), out = [];
  if (!Number.isFinite(k0)) return out;
  for (let i = 0; ; i++) {
    const v = (k0 + i) * step;
    if (!(v <= hi)) return out;
    if (i >= GRID_LINE_CAP) return [];
    out.push(v);
  }
}

// A sheet the drawer can place: finite bounds whose spans are finite too.
const drawable = ({ bbox }) => [...bbox.min, ...bbox.max].every(Number.isFinite)
  && Number.isFinite(bbox.max[0] - bbox.min[0]) && Number.isFinite(bbox.max[1] - bbox.min[1]);

// Curves are flattened at CIRCLE_SEGS per full circle, raised only where a chord at that
// count would stray more than a quarter pixel from the curve (a radius of roughly 470 px).
const segsFor = (scale) => (radiusMm) => {
  const rPx = radiusMm * scale;
  if (!(rPx > 0) || !Number.isFinite(rPx)) return CIRCLE_SEGS;
  const needed = Math.ceil(Math.PI / Math.acos(Math.max(-1, 1 - 0.25 / rPx)));
  return Math.min(4096, Math.max(CIRCLE_SEGS, needed));
};

const formatMm = (v, digits) => `${v.toFixed(digits)} mm`;
const LABEL_KEY_CHARS = 8;

// A gap's label: its distance to two decimals, and on a sheet of more than two shapes the
// keys of its pair first, each cut to LABEL_KEY_CHARS ("spring_l-b 0.30 mm"). A gap that
// is not zero but would print as 0.00 reads "<0.01 mm", so it is never taken for a touch;
// a true 0 (touching, not overlapping) still reads "0.00 mm".
export function gapLabel(g, shapeCount) {
  let text = formatMm(g.distance, 2);
  if (g.distance > 0 && text === formatMm(0, 2)) text = "<0.01 mm";
  if (shapeCount <= 2) return text;
  const key = (k) => String(k).slice(0, LABEL_KEY_CHARS);
  return `${key(g.a)}-${key(g.b)} ${text}`;
}

// Labels on white boxes, kept inside the image and clear of each other: `place` tries each
// candidate top-left in turn and takes the first whose box is inside and overlaps no box
// already placed (else the first candidate, clamped inside), and returns its box. Nothing
// is drawn until `draw()`, so leader lines can go underneath every label.
function labeller(r, scale) {
  const taken = [], queued = [];
  const pad = scale * 2;
  const boxAt = (x, y, w, h) => ({ x0: x - pad, y0: y - pad, x1: x + w + pad, y1: y + h + pad });
  const inside = (b) => b.x0 >= 0 && b.y0 >= 0 && b.x1 <= r.width && b.y1 <= r.height;
  const free = (b) => taken.every((t) => b.x1 <= t.x0 || t.x1 <= b.x0 || b.y1 <= t.y0 || t.y1 <= b.y0);
  const place = (text, candidates, colour) => {
    const { w, h } = textSize(text, scale);
    let at = candidates.map(([x, y]) => [Math.round(x), Math.round(y)]).find(([x, y]) => {
      const b = boxAt(x, y, w, h);
      return inside(b) && free(b);
    });
    if (!at) {
      const [x, y] = candidates[0];
      at = [Math.round(Math.min(Math.max(pad, x), r.width - w - pad)), Math.round(Math.min(Math.max(pad, y), r.height - h - pad))];
    }
    const box = boxAt(at[0], at[1], w, h);
    taken.push(box);
    queued.push({ box, text, at, colour });
    return box;
  };
  const draw = () => {
    for (const { box, text, at, colour } of queued) {
      fillRect(r, box.x0, box.y0, box.x1, box.y1, WHITE, 0.85);
      drawText(r, text, at[0], at[1], scale, colour);
    }
  };
  return { place, draw };
}

function drawSheet(sheet, size) {
  const r = createRaster(size, size);
  const [minX, minY] = sheet.bbox.min, [maxX, maxY] = sheet.bbox.max;
  const bw = Math.max(maxX - minX, 1e-9), bh = Math.max(maxY - minY, 1e-9);
  const inner = size * (1 - 2 * MARGIN);
  const scale = Math.min(inner / bw, inner / bh);
  const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
  const toPx = ([x, y]) => [size / 2 + (x - cx) * scale, size / 2 - (y - cy) * scale];
  const toMm = (X, Y) => [cx + (X - size / 2) / scale, cy - (Y - size / 2) / scale];
  const segs = segsFor(scale);
  const ringsOf = (regions) => regions.flatMap((rg) => [rg.outer, ...(rg.holes ?? [])].map((c) => tessellateContour(c, segs).map(toPx)));
  const textScale = Math.max(1, Math.round(size / 512));
  const marginPx = size * MARGIN;

  // The grid, then the axes through the origin when it is in view.
  const [viewX0, viewY1] = toMm(0, 0), [viewX1, viewY0] = toMm(size, size);
  const step = gridStep(Math.max(viewX1 - viewX0, viewY1 - viewY0));
  for (const x of gridLines(viewX0, viewX1, step)) {
    const X = toPx([x, 0])[0];
    strokePolyline(r, [[X, 0], [X, size]], { width: 1, colour: GRID });
  }
  for (const y of gridLines(viewY0, viewY1, step)) {
    const Y = toPx([0, y])[1];
    strokePolyline(r, [[0, Y], [size, Y]], { width: 1, colour: GRID });
  }
  if (viewX0 <= 0 && 0 <= viewX1 && viewY0 <= 0 && 0 <= viewY1) {
    const [OX, OY] = toPx([0, 0]);
    strokePolyline(r, [[OX, 0], [OX, size]], { width: 1, colour: AXIS });
    strokePolyline(r, [[0, OY], [size, OY]], { width: 1, colour: AXIS });
  }

  const shapes = sheet.shapes.map((s, i) => ({ ...s, colour: SHAPE_COLOURS[i % SHAPE_COLOURS.length], rings: ringsOf(s.regions) }));
  for (const s of shapes) fillRings(r, s.rings, s.colour, SHAPE_FILL_ALPHA);
  for (const o of sheet.overlaps ?? []) fillRings(r, ringsOf(o.regions), RED, 1);
  // A white ring around each corner dot parts it from the fill and the grid. The rings go
  // down BEFORE every outline, so an outline passing close to a corner — a neighbour's
  // above all — is never cut by one; the dots go on top.
  const cornerPx = shapes.flatMap((s) => (s.corners ?? []).map((c) => ({ at: toPx(c), colour: s.colour })));
  for (const { at: [X, Y] } of cornerPx) fillDisc(r, X, Y, CORNER_DOT_PX + 4, WHITE);
  for (const s of shapes) for (const ring of s.rings) strokePolyline(r, ring, { width: OUTLINE_PX, closed: true, colour: s.colour });
  for (const { at: [X, Y], colour } of cornerPx) fillDisc(r, X, Y, CORNER_DOT_PX, colour);

  // The scale bar: one grid step, bottom left — left out when one step is wider than the
  // drawing (a profile under a millimetre across), rather than drawn at the wrong length.
  const { place, draw: drawLabels } = labeller(r, textScale);
  const { h: textH } = textSize("0", textScale);
  const barPx = step * scale;
  if (barPx <= size - 2 * marginPx) {
    const x0 = marginPx, y = size - marginPx / 2;
    strokePolyline(r, [[x0, y], [x0 + barPx, y]], { width: 2, colour: INK });
    strokePolyline(r, [[x0, y - 4 * textScale], [x0, y + 4 * textScale]], { width: 2, colour: INK });
    strokePolyline(r, [[x0 + barPx, y - 4 * textScale], [x0 + barPx, y + 4 * textScale]], { width: 2, colour: INK });
    place(formatMm(step, 0), [[x0 + barPx + 6 * textScale, y - textH / 2]], INK);
  }
  const unmeasured = sheet.unmeasured?.length ?? 0, dropped = sheet.dropped?.length ?? 0;
  const captions = [
    ...(unmeasured ? [`${unmeasured} pair(s) not measured`] : []),
    ...(dropped ? [`${dropped} shape(s) not drawn`] : []),
  ];
  captions.forEach((text, i) => place(text, [[marginPx, marginPx / 2 - textH / 2 + i * (textH + 6 * textScale)]], INK));

  // Gaps: the line between the closest points, then the labels on top of every line,
  // nearest pair first so the smallest gaps get the places closest to their lines. A
  // label pushed away from its line by others is tied back to it by a thin leader.
  const gaps = (sheet.gaps ?? []).filter((g) => !g.overlap).map((g) => ({ g, a: toPx(g.pa), b: toPx(g.pb) }));
  for (const { a, b } of gaps) {
    strokePolyline(r, [a, b], { width: GAP_LINE_PX, colour: RED });
    fillDisc(r, a[0], a[1], CORNER_DOT_PX, RED);
    fillDisc(r, b[0], b[1], CORNER_DOT_PX, RED);
  }
  const gapLabels = [...gaps].sort((p, q) => p.g.distance - q.g.distance).map(({ g, a, b }) => {
    const text = gapLabel(g, shapes.length);
    const { w } = textSize(text, textScale);
    const mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2;
    const gapPx = 6 * textScale, rowPx = textH + 6 * textScale;
    const candidates = [];
    for (let k = 0; k < 16; k++) {
      for (const y of [my - textH - gapPx - k * rowPx, my + gapPx + k * rowPx]) {
        candidates.push([mx + gapPx, y], [mx - gapPx - w, y]);
      }
    }
    const box = place(text, candidates, RED);
    return { box, mx, my };
  });
  for (const { box, mx, my } of gapLabels) {
    // Leader from the label's nearest edge to the line's midpoint, when it is not beside it.
    const ex = Math.min(Math.max(mx, box.x0), box.x1), ey = Math.min(Math.max(my, box.y0), box.y1);
    if (Math.hypot(ex - mx, ey - my) > 10 * textScale) strokePolyline(r, [[ex, ey], [mx, my]], { width: 1, colour: RED, alpha: 0.6 });
  }
  drawLabels();
  return r;
}

function base64(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

const dataUrl = async (sheet, size) => `data:image/png;base64,${base64(await encodePng(drawSheet(sheet, size).data, size, size))}`;

/**
 * Draw each profile sheet as a `size` x `size` PNG (default 1024), returned in sheet order
 * as `{ probe, image }` with `image` a `data:image/png;base64,` URL. A sheet whose drawing
 * would pass MAX_IMAGE_CHARS is drawn smaller (never below MIN_SIZE, nor above `size`).
 * A sheet whose bounds (or their spans) are not finite is left out.
 */
export async function drawProfileSheets(sheets, { size = DEFAULT_SIZE } = {}) {
  if (!(Number.isInteger(size) && size >= 64 && size <= 4096)) {
    throw new Error(`drawProfileSheets: size must be an integer from 64 to 4096, got ${size}`);
  }
  const out = [];
  for (const sheet of sheets) {
    if (!drawable(sheet)) continue;
    let side = size, image = await dataUrl(sheet, side);
    while (image.length > MAX_IMAGE_CHARS && side > MIN_SIZE) {
      side = Math.max(MIN_SIZE, Math.floor(side * 0.75));
      image = await dataUrl(sheet, side);
    }
    out.push({ probe: sheet.probe, image });
  }
  return out;
}
