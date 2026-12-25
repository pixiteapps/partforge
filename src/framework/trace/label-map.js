// The colour map of a trace: one label byte a pixel, a palette index or NONE.
// Labelling, cleaning (nothing narrower than the smallest feature), connected
// regions and their facts. Everything an edit changes is a colour map; the
// outlines are always made again from it.
//
// Connectivity is 4-neighbour for every label, NONE included: two pixels of
// one label that touch only at a corner are two regions.

import { chamfer } from "./morph.js";
import { nearestColor } from "./palette.js";

/** @typedef {{ width: number, height: number, labels: Uint8Array }} LabelMap */
/** @typedef {{ id: number, label: number, area: number, widthPx: number, cx: number, cy: number, minX: number, minY: number, maxX: number, maxY: number }} Region */

/** The label of a pixel that is not subject. */
export const NONE = 255;

const BIG = 0x3fffffff;
const MAX_CLEAN_PASSES = 8;

/**
 * Give each subject pixel the palette colour nearest to it in Lab.
 * @param {import("./lab.js").LabImage} lab @param {import("./morph.js").Mask} mask
 * @param {Float32Array} palette 3 floats a colour
 * @returns {LabelMap}
 */
export function labelPixels(lab, mask, palette) {
  const { width, height } = lab;
  const labels = new Uint8Array(width * height).fill(NONE);
  for (let i = 0; i < labels.length; i++) {
    if (mask.bits[i]) labels[i] = nearestColor(palette, lab.lab[i * 3], lab.lab[i * 3 + 1], lab.lab[i * 3 + 2]);
  }
  return { width, height, labels };
}

/**
 * The distance from each pixel's centre to the nearest edge of its own region,
 * in sixths of a pixel (a 6-8 chamfer; a pixel on the edge is 3, half a pixel).
 * The image border is an edge.
 */
function edgeDistance({ width, height, labels }) {
  const d = new Int32Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x, l = labels[i];
      const edge = x === 0 || y === 0 || x === width - 1 || y === height - 1
        || labels[i - 1] !== l || labels[i + 1] !== l || labels[i - width] !== l || labels[i + width] !== l;
      d[i] = edge ? 3 : BIG;
    }
  }
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x;
      if (d[i] === 3) continue;
      d[i] = Math.min(d[i], d[i - 1] + 6, d[i - width] + 6, d[i - width - 1] + 8, d[i - width + 1] + 8);
    }
  }
  for (let y = height - 2; y >= 1; y--) {
    for (let x = width - 2; x >= 1; x--) {
      const i = y * width + x;
      if (d[i] === 3) continue;
      d[i] = Math.min(d[i], d[i + 1] + 6, d[i + width] + 6, d[i + width + 1] + 8, d[i + width - 1] + 8);
    }
  }
  return d;
}

/**
 * The 4-connected regions of a colour map.
 *
 * A region's `widthPx` is twice the largest distance from one of its pixel
 * centres to its own edge: the diameter of the largest disc, centred on a
 * pixel, that fits in it. It reads low, never high: an even width by one
 * pixel (a stripe 4 wide reads 3), and a round region by up to 6% more (the
 * distance is a 3-4 chamfer, integers so the same on every machine). `cx, cy` is the pixel that distance is measured at, the first
 * in scan order: a point well inside the region.
 * @param {LabelMap} map
 * @returns {{ ids: Int32Array, regions: Region[] }} a region id a pixel; `regions[id]`
 */
export function regionsOf(map) {
  const { width, height, labels } = map;
  const n = width * height;
  const ids = new Int32Array(n).fill(-1);
  const d = edgeDistance(map);
  const regions = [];
  const stack = new Int32Array(n);
  for (let start = 0; start < n; start++) {
    if (ids[start] >= 0) continue;
    const id = regions.length, label = labels[start];
    const r = { id, label, area: 0, widthPx: 0, cx: start % width, cy: (start / width) | 0,
      minX: width, minY: height, maxX: -1, maxY: -1 };
    let top = 0, best = -1, bestAt = start;
    stack[top++] = start;
    ids[start] = id;
    while (top) {
      const i = stack[--top];
      const x = i % width, y = (i / width) | 0;
      r.area++;
      if (x < r.minX) r.minX = x;
      if (x > r.maxX) r.maxX = x;
      if (y < r.minY) r.minY = y;
      if (y > r.maxY) r.maxY = y;
      if (d[i] > best || (d[i] === best && i < bestAt)) { best = d[i]; bestAt = i; }
      if (x > 0 && ids[i - 1] < 0 && labels[i - 1] === label) { ids[i - 1] = id; stack[top++] = i - 1; }
      if (x < width - 1 && ids[i + 1] < 0 && labels[i + 1] === label) { ids[i + 1] = id; stack[top++] = i + 1; }
      if (y > 0 && ids[i - width] < 0 && labels[i - width] === label) { ids[i - width] = id; stack[top++] = i - width; }
      if (y < height - 1 && ids[i + width] < 0 && labels[i + width] === label) { ids[i + width] = id; stack[top++] = i + width; }
    }
    r.widthPx = best / 3;
    r.cx = bestAt % width;
    r.cy = (bestAt / width) | 0;
    regions.push(r);
  }
  return { ids, regions };
}

/**
 * Give each listed region to the neighbouring colour it shares the most
 * boundary with (a tie goes to the lower label). NONE takes it only when no
 * colour touches it. Smaller regions go first, and each sees the ones before.
 * @param {LabelMap} map @param {Int32Array} ids from `regionsOf(map)` @param {number[]} regionIds
 * @returns {LabelMap}
 */
export function absorb(map, ids, regionIds) {
  const { width, height } = map;
  const labels = new Uint8Array(map.labels);
  if (!regionIds.length) return { width, height, labels };
  const wanted = new Map(regionIds.map((id) => [id, []]));
  for (let i = 0; i < ids.length; i++) wanted.get(ids[i])?.push(i);
  const order = [...wanted.entries()].sort((a, b) => a[1].length - b[1].length || a[0] - b[0]);
  const counts = new Int32Array(256);
  for (const [id, cells] of order) {
    counts.fill(0);
    const tally = (j) => { if (ids[j] !== id) counts[labels[j]]++; };
    for (const i of cells) {
      const x = i % width, y = (i / width) | 0;
      if (x > 0) tally(i - 1);
      if (x < width - 1) tally(i + 1);
      if (y > 0) tally(i - width);
      if (y < height - 1) tally(i + width);
    }
    let to = NONE, most = 0;
    for (let l = 0; l < NONE; l++) if (counts[l] > most) { most = counts[l]; to = l; }
    for (const i of cells) labels[i] = to;
  }
  return { width, height, labels };
}

/** For each label present, the count of that label over the window round each pixel. */
function windowCounts({ width, height, labels }, r) {
  const present = new Set();
  for (let i = 0; i < labels.length; i++) if (labels[i] !== NONE) present.add(labels[i]);
  const W = width + 1;
  const out = [];
  for (const label of [...present].sort((a, b) => a - b)) {
    const sum = new Int32Array(W * (height + 1));          // an integral image
    for (let y = 0; y < height; y++) {
      let row = 0;
      for (let x = 0; x < width; x++) {
        if (labels[y * width + x] === label) row++;
        sum[(y + 1) * W + x + 1] = sum[y * W + x + 1] + row;
      }
    }
    out.push({ label, count: (x, y) => {
      const x0 = Math.max(0, x - r), x1 = Math.min(width, x + r + 1);
      const y0 = Math.max(0, y - r), y1 = Math.min(height, y + r + 1);
      return sum[y1 * W + x1] - sum[y0 * W + x1] - sum[y1 * W + x0] + sum[y0 * W + x0];
    } });
  }
  return out;
}

/**
 * A majority filter: each coloured pixel takes the colour most common in the
 * size×size window round it (its own on a tie it is part of, else the lower
 * label). NONE pixels do not vote, are never changed and are never made: the
 * subject's edge belongs to the mask.
 * @param {LabelMap} map @param {number} size odd @param {import("./morph.js").Mask} [within]
 * @returns {LabelMap}
 */
export function majority(map, size, within) {
  const { width, height } = map;
  const labels = new Uint8Array(map.labels);
  const r = Math.max(1, (size - 1) >> 1);
  const counts = windowCounts(map, r);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x, own = map.labels[i];
      if (own === NONE || (within && !within.bits[i])) continue;
      let best = own, most = 0, ownCount = 0;
      for (const { label, count } of counts) {
        const c = count(x, y);
        if (label === own) ownCount = c;
        if (c > most) { most = c; best = label; }
      }
      labels[i] = ownCount === most ? own : best;
    }
  }
  return { width, height, labels };
}

/**
 * One cleaning pass. Each colour is OPENED by a disc `minFeaturePx` across:
 * what a disc that size can reach from inside the colour's own region is kept,
 * and the rest (specks, necks, whiskers, slivers along an edge) is thin. Thin
 * pixels then take the colour of the nearest kept pixel, walking through the
 * subject only. A thin part no kept colour can reach becomes NONE.
 * @returns {{ labels: Uint8Array, changed: number }}
 */
function cleanPass(map, minFeaturePx) {
  const { width, height, labels } = map;
  const n = width * height;
  const d = edgeDistance(map);
  const core = new Uint8Array(n);
  const present = new Set();
  for (let i = 0; i < n; i++) {
    if (labels[i] === NONE) continue;
    present.add(labels[i]);
    if (d[i] >= 3 * minFeaturePx) core[i] = 1;
  }

  // keep: same label, within reach of a core pixel of that label, and joined
  // to it through kept pixels (a speck beside a large region is not kept).
  const keep = new Uint8Array(core);
  const queue = new Int32Array(n);
  let head = 0, tail = 0;
  const reach = 3 * minFeaturePx - 3;                      // in sixths of a pixel, centre to centre
  const notCore = new Uint8Array(n);
  for (const label of present) {
    for (let i = 0; i < n; i++) notCore[i] = core[i] && labels[i] === label ? 0 : 1;
    const dist = chamfer(notCore, width, height, false);   // 3-4 units: thirds of a pixel
    head = tail = 0;
    for (let i = 0; i < n; i++) if (core[i] && labels[i] === label) queue[tail++] = i;
    const take = (j) => {
      if (!keep[j] && labels[j] === label && 2 * dist[j] <= reach) { keep[j] = 1; queue[tail++] = j; }
    };
    while (head < tail) {
      const i = queue[head++];
      const x = i % width;
      if (x > 0) take(i - 1);
      if (x < width - 1) take(i + 1);
      if (i >= width) take(i - width);
      if (i + width < n) take(i + width);
    }
  }

  // Thin pixels take the colour of the nearest kept pixel, breadth first from
  // every kept pixel at once (in scan order, so the answer is one answer).
  const out = new Uint8Array(labels);
  const done = new Uint8Array(keep);
  head = tail = 0;
  for (let i = 0; i < n; i++) if (keep[i]) queue[tail++] = i;
  const spread = (j, label) => {
    if (!done[j] && labels[j] !== NONE) { done[j] = 1; out[j] = label; queue[tail++] = j; }
  };
  while (head < tail) {
    const i = queue[head++];
    const x = i % width;
    if (x > 0) spread(i - 1, out[i]);
    if (x < width - 1) spread(i + 1, out[i]);
    if (i >= width) spread(i - width, out[i]);
    if (i + width < n) spread(i + width, out[i]);
  }
  let changed = 0;
  for (let i = 0; i < n; i++) {
    if (labels[i] !== NONE && !done[i]) out[i] = NONE;
    if (out[i] !== labels[i]) changed++;
  }
  return { labels: out, changed };
}

/**
 * Remove what is narrower than `minFeaturePx`: no region, neck or whisker of a
 * colour is left that a disc that size does not fit in. NONE is not cleaned (a
 * small hole in the subject stays), and the subject's edge moves only where a
 * part of the subject is too thin for any colour.
 * @param {LabelMap} map @param {number} minFeaturePx
 * @returns {LabelMap}
 */
export function cleanLabels(map, minFeaturePx) {
  const { width, height } = map;
  let labels = new Uint8Array(map.labels);
  if (!(minFeaturePx > 1)) return { width, height, labels };
  for (let pass = 0; pass < MAX_CLEAN_PASSES; pass++) {
    const next = cleanPass({ width, height, labels }, minFeaturePx);
    labels = next.labels;
    if (next.changed === 0) break;
  }
  return { width, height, labels };
}
