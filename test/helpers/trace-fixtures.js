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
