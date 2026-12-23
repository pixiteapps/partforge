// Anti-aliased drawing into an RGBA buffer for the profile drawer: filled polygons (even-odd
// over any number of rings), stroked polylines, discs, rectangles and the bitmap font.
// Plain arithmetic over typed arrays — no canvas, no DOM — so it runs the same in a Web
// Worker and in Node, and gives the same pixels for the same calls.
//
// Coordinates are continuous pixels: pixel (i, j) covers [i, i+1] x [j, j+1], y down.
// Every primitive first builds a coverage mask (0..1 per pixel), then blends its colour
// through it once, so overlapping pieces of one primitive never double-darken.
import { GLYPH_W, GLYPH_H, DESCENDER_H, descends, glyphCells } from "./font.js";

const SUB = 4; // sub-scanlines per pixel row when filling; horizontal coverage is exact

/** A white `width` x `height` canvas: `{ width, height, data }`, data RGBA bytes. */
export function createRaster(width, height) {
  return { width, height, data: new Uint8Array(width * height * 4).fill(255), cov: new Float32Array(width * height) };
}

/** `#rrggbb` as [r, g, b]. */
export const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

// Blend `colour` at `alpha` through the coverage mask inside the box, clearing the mask.
function blend(r, box, colour, alpha) {
  const { width, data, cov } = r;
  const x0 = Math.max(0, box.x0), x1 = Math.min(r.width - 1, box.x1);
  const y0 = Math.max(0, box.y0), y1 = Math.min(r.height - 1, box.y1);
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const i = y * width + x;
      const c = cov[i];
      if (c <= 0) continue;
      cov[i] = 0;
      const a = alpha * (c >= 1 ? 1 : c);
      const p = i * 4;
      for (let k = 0; k < 3; k++) data[p + k] = Math.round(data[p + k] * (1 - a) + colour[k] * a);
    }
  }
}

const emptyBox = () => ({ x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity });
const growBox = (b, x0, y0, x1, y1) => {
  if (x0 < b.x0) b.x0 = x0; if (y0 < b.y0) b.y0 = y0;
  if (x1 > b.x1) b.x1 = x1; if (y1 > b.y1) b.y1 = y1;
};

/**
 * Fill the area inside `rings` (each a list of [x, y] pixel points, closed implicitly) by
 * the even-odd rule, so a region's holes — given as further rings — stay empty.
 */
export function fillRings(r, rings, colour, alpha = 1) {
  const { width, height, cov } = r;
  const edges = [];
  for (const ring of rings) {
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i], b = ring[(i + 1) % ring.length];
      if (a[1] === b[1]) continue;
      const [lo, hi] = a[1] < b[1] ? [a, b] : [b, a];
      edges.push({ ymin: lo[1], ymax: hi[1], x0: lo[0], y0: lo[1], k: (hi[0] - lo[0]) / (hi[1] - lo[1]) });
    }
  }
  if (!edges.length) return;
  edges.sort((p, q) => p.ymin - q.ymin);
  const rowStart = Math.max(0, Math.floor(edges[0].ymin));
  let ymax = -Infinity;
  for (const e of edges) if (e.ymax > ymax) ymax = e.ymax;
  const rowEnd = Math.min(height - 1, Math.floor(ymax));
  const box = emptyBox();
  let next = 0, active = [];
  const xs = [];
  for (let row = rowStart; row <= rowEnd; row++) {
    for (let s = 0; s < SUB; s++) {
      const y = row + (s + 0.5) / SUB;
      while (next < edges.length && edges[next].ymin <= y) active.push(edges[next++]);
      active = active.filter((e) => e.ymax > y);
      xs.length = 0;
      for (const e of active) if (e.ymin <= y) xs.push(e.x0 + (y - e.y0) * e.k);
      xs.sort((p, q) => p - q);
      for (let i = 0; i + 1 < xs.length; i += 2) {
        const xa = Math.max(0, xs[i]), xb = Math.min(width, xs[i + 1]);
        if (xb <= xa) continue;
        const ia = Math.floor(xa), ib = Math.min(width - 1, Math.floor(xb));
        const base = row * width;
        if (ia === ib) cov[base + ia] += (xb - xa) / SUB;
        else {
          cov[base + ia] += (ia + 1 - xa) / SUB;
          for (let x = ia + 1; x < ib; x++) cov[base + x] += 1 / SUB;
          cov[base + ib] += (xb - ib) / SUB;
        }
        growBox(box, ia, row, ib, row);
      }
    }
  }
  if (box.x1 >= box.x0) blend(r, box, colour, alpha);
}

// Coverage of the segment a-b drawn `w` pixels wide, max-ed into the mask.
function segmentCoverage(r, a, b, w, box) {
  const { width, height, cov } = r;
  const hw = w / 2;
  const x0 = Math.max(0, Math.floor(Math.min(a[0], b[0]) - hw - 1));
  const x1 = Math.min(width - 1, Math.ceil(Math.max(a[0], b[0]) + hw + 1));
  const y0 = Math.max(0, Math.floor(Math.min(a[1], b[1]) - hw - 1));
  const y1 = Math.min(height - 1, Math.ceil(Math.max(a[1], b[1]) + hw + 1));
  if (x1 < x0 || y1 < y0) return;
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  for (let y = y0; y <= y1; y++) {
    const py = y + 0.5;
    for (let x = x0; x <= x1; x++) {
      const px = x + 0.5;
      let t = len2 > 0 ? ((px - a[0]) * dx + (py - a[1]) * dy) / len2 : 0;
      if (t < 0) t = 0; else if (t > 1) t = 1;
      const ex = px - (a[0] + t * dx), ey = py - (a[1] + t * dy);
      const c = hw + 0.5 - Math.sqrt(ex * ex + ey * ey);
      if (c <= 0) continue;
      const i = y * width + x;
      const v = c > 1 ? 1 : c;
      if (v > cov[i]) cov[i] = v;
    }
  }
  growBox(box, x0, y0, x1, y1);
}

/** Stroke a polyline `w` pixels wide (round joins and ends); `closed` joins last to first. */
export function strokePolyline(r, points, { width: w = 1, closed = false, colour, alpha = 1 }) {
  const box = emptyBox();
  const n = points.length;
  if (n === 1) segmentCoverage(r, points[0], points[0], w, box);
  for (let i = 0; i + 1 < n; i++) segmentCoverage(r, points[i], points[i + 1], w, box);
  if (closed && n > 2) segmentCoverage(r, points[n - 1], points[0], w, box);
  if (box.x1 >= box.x0) blend(r, box, colour, alpha);
}

/** A disc of `diameter` pixels centred on (cx, cy). */
export function fillDisc(r, cx, cy, diameter, colour, alpha = 1) {
  const box = emptyBox();
  // A zero-length segment of width `diameter` is exactly the disc.
  segmentCoverage(r, [cx, cy], [cx, cy], diameter, box);
  if (box.x1 >= box.x0) blend(r, box, colour, alpha);
}

/** The whole pixels [x0, x1) x [y0, y1), at `alpha`. */
export function fillRect(r, x0, y0, x1, y1, colour, alpha = 1) {
  const box = { x0: Math.max(0, Math.round(x0)), y0: Math.max(0, Math.round(y0)), x1: Math.min(r.width, Math.round(x1)) - 1, y1: Math.min(r.height, Math.round(y1)) - 1 };
  for (let y = box.y0; y <= box.y1; y++) for (let x = box.x0; x <= box.x1; x++) r.cov[y * r.width + x] = 1;
  if (box.x1 >= box.x0 && box.y1 >= box.y0) blend(r, box, colour, alpha);
}

/** The pixel size of `text` drawn at `scale` (each font cell is `scale` pixels). */
export const textSize = (text, scale) => ({ w: text.length * (GLYPH_W + 1) * scale - scale, h: (GLYPH_H + (descends(text) ? DESCENDER_H : 0)) * scale });

/** `text` in the bitmap font with its top-left at whole pixel (x, y), no background. */
export function drawText(r, text, x, y, scale, colour) {
  const x0 = Math.round(x), y0 = Math.round(y);
  for (let i = 0; i < text.length; i++) {
    const gx = x0 + i * (GLYPH_W + 1) * scale;
    for (const [c, row] of glyphCells(text[i])) fillRect(r, gx + c * scale, y0 + row * scale, gx + (c + 1) * scale, y0 + (row + 1) * scale, colour);
  }
}
