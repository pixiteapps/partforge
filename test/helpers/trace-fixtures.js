// Test-only helpers for the image-trace tests: the drawn fixtures
// (scripts/make-trace-fixtures.mjs), small hand-written colour maps, and the
// mask comparison the subject gate is stated in.
import { readFileSync } from "node:fs";
import { PNG } from "pngjs";

const DIR = new URL("../fixtures/trace/", import.meta.url);

export function readPng(url) {
  const png = PNG.sync.read(readFileSync(url));
  return { width: png.width, height: png.height, data: new Uint8Array(png.data) };
}

/** A fixture's pixels and its true subject mask. `cutout` has no mask of its own. */
export function loadFixture(name) {
  const pixels = readPng(new URL(`${name}.png`, DIR));
  let truth = null;
  try {
    const m = readPng(new URL(`${name}.mask.png`, DIR));
    const bits = new Uint8Array(m.width * m.height);
    for (let i = 0; i < bits.length; i++) bits[i] = m.data[i * 4] > 127 ? 1 : 0;
    truth = { width: m.width, height: m.height, bits };
  } catch { /* no mask */ }
  return { pixels, truth };
}

/** Intersection over union of two masks. */
export function iou(a, b) {
  let inter = 0, union = 0;
  for (let i = 0; i < a.bits.length; i++) {
    if (a.bits[i] && b.bits[i]) inter++;
    if (a.bits[i] || b.bits[i]) union++;
  }
  return union ? inter / union : 1;
}

export function fullMask({ width, height }) {
  return { width, height, bits: new Uint8Array(width * height).fill(1) };
}

/** A solid opaque image. */
export function solid(width, height, rgb = [120, 60, 30]) {
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    data[i * 4] = rgb[0]; data[i * 4 + 1] = rgb[1]; data[i * 4 + 2] = rgb[2]; data[i * 4 + 3] = 255;
  }
  return { width, height, data };
}

/** A colour map from rows of text: a digit is a label, `.` is NONE (255). */
export function mapOf(rows) {
  const height = rows.length, width = rows[0].length;
  const labels = new Uint8Array(width * height);
  rows.forEach((row, y) => {
    if (row.length !== width) throw new Error(`mapOf: row ${y} has ${row.length} cells, not ${width}`);
    for (let x = 0; x < width; x++) labels[y * width + x] = row[x] === "." ? 255 : Number(row[x]);
  });
  return { width, height, labels };
}

/** The rows of text mapOf reads, for comparing maps in a test. */
export function rowsOf(map) {
  const rows = [];
  for (let y = 0; y < map.height; y++) {
    let row = "";
    for (let x = 0; x < map.width; x++) {
      const l = map.labels[y * map.width + x];
      row += l === 255 ? "." : String(l);
    }
    rows.push(row);
  }
  return rows;
}

/** A mask as an opaque white-on-black image, the form `mask:<file>` reads. */
export function maskAsPixels(mask) {
  const data = new Uint8Array(mask.width * mask.height * 4);
  for (let i = 0; i < mask.bits.length; i++) {
    const v = mask.bits[i] ? 255 : 0;
    data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = v;
    data[i * 4 + 3] = 255;
  }
  return { width: mask.width, height: mask.height, data };
}

/** Twice-signed shoelace area of a ring in pixel coordinates: positive when clockwise on screen. */
export function ringArea(ring) {
  let a = 0;
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i], q = ring[(i + 1) % ring.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
}

/** The net area of a label's regions (outers less holes), in px². */
export function shapeArea(regions) {
  let a = 0;
  for (const region of regions) for (const ring of region) a += ringArea(ring);
  return a;
}

/**
 * Tiling check (a): every directed segment of every ring has its reverse in
 * exactly one other ring, or lies on the silhouette (the NONE side). Returns
 * { unmatched, doubled, silhouette }: the first two must be 0.
 */
export function segmentPairing(shapes) {
  const key = (p, q) => `${p[0]},${p[1]}>${q[0]},${q[1]}`;
  const count = new Map();
  for (const regions of shapes.values()) {
    for (const region of regions) {
      for (const ring of region) {
        for (let i = 0; i < ring.length; i++) {
          const k = key(ring[i], ring[(i + 1) % ring.length]);
          count.set(k, (count.get(k) ?? 0) + 1);
        }
      }
    }
  }
  let doubled = 0, silhouette = 0, paired = 0;
  for (const [k, n] of count) {
    if (n > 1) doubled++;
    const [p, q] = k.split(">");
    if (count.has(`${q}>${p}`)) paired++; else silhouette++;
  }
  return { doubled, silhouette, paired };
}
