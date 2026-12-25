// The palette of a trace: parsing `--colors`, and picking colours from the
// subject's own pixels for `auto:N`.

import { kmeans } from "./kmeans.js";
import { labOfHex, labToHex } from "./lab.js";

/** @typedef {{ name: string, hex: string }} TraceColor */

export const MIN_COLORS = 2;
export const MAX_COLORS = 8;
/** The name of the document shape that is every colour taken as one. */
export const SILHOUETTE = "silhouette";
export const COLOR_NAME_RE = /^[a-z][a-z0-9_-]*$/i;

const FORM = "name=#rrggbb,name=#rrggbb,… (2 to 8 colours) or auto:N (auto:2 to auto:8)";
const refuse = (what) => { throw new Error(`trace: --colors ${what}`); };

/** `#rgb` or `#rrggbb` → lower-case `#rrggbb`, or null. */
export function normalizeHex(text) {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(text).trim());
  if (!m) return null;
  const h = m[1].toLowerCase();
  return `#${h.length === 3 ? h.replace(/./g, "$&$&") : h}`;
}

/**
 * Check a colour list (from `--colors` or a recipe) and return it normalized:
 * names, hexes, count, no name twice. Throws `trace: --colors …`.
 * @param {{ name: string, hex: string }[]} colors
 * @returns {TraceColor[]}
 */
export function normalizeColors(colors) {
  const out = [];
  for (const c of colors) {
    const name = String(c?.name ?? "");
    if (!COLOR_NAME_RE.test(name)) {
      refuse(`got the name "${name}"; a name starts with a letter and holds letters, digits, - and _`);
    }
    const hex = normalizeHex(c.hex);
    if (!hex) refuse(`got "${c.hex}" for "${name}"; a colour is #rrggbb`);
    out.push({ name, hex });
  }
  if (out.length < MIN_COLORS || out.length > MAX_COLORS) {
    refuse(`got ${out.length} colour${out.length === 1 ? "" : "s"}; give 2 to 8 colours, as ${FORM}`);
  }
  const seen = new Set();
  for (const { name } of out) {
    if (name.toLowerCase() === "none") refuse(`"none" is reserved for what is not subject; give that colour another name`);
    if (name.toLowerCase() === SILHOUETTE) refuse(`"${SILHOUETTE}" is reserved for the shape that holds every colour as one; give that colour another name`);
    if (seen.has(name)) refuse(`"${name}" is given twice; each colour needs its own name`);
    seen.add(name);
  }
  return out;
}

/** Check an `auto:N` count. Throws `trace: --colors …`. */
export function checkAuto(n, shown = `auto:${n}`) {
  if (!Number.isInteger(n) || n < MIN_COLORS || n > MAX_COLORS) {
    refuse(`got ${shown}; automatic colours are auto:2 to auto:8`);
  }
  return n;
}

/**
 * Parse `--colors`: named colours, or `auto:N`.
 * @param {string} text
 * @returns {{ colors: TraceColor[] } | { auto: number }}
 */
export function parseColors(text) {
  const src = String(text ?? "").trim();
  if (/^auto:/i.test(src)) return { auto: checkAuto(Number(src.slice(5)), `"${src}"`) };
  if (!src) refuse(`is empty; give ${FORM}`);
  const colors = [];
  for (const part of src.split(",")) {
    const item = part.trim();
    const eq = item.indexOf("=");
    if (eq < 0) refuse(`got "${item}"; each colour is name=#rrggbb, as ${FORM}`);
    colors.push({ name: item.slice(0, eq).trim(), hex: item.slice(eq + 1).trim() });
  }
  return { colors: normalizeColors(colors) };
}

/** The palette in Lab: 3 floats a colour. @param {TraceColor[]} colors @returns {Float32Array} */
export function paletteLab(colors) {
  const out = new Float32Array(colors.length * 3);
  colors.forEach((c, i) => out.set(labOfHex(c.hex), i * 3));
  return out;
}

/** The index of the palette colour nearest to a Lab point. A tie goes to the lower index. */
export function nearestColor(palette, L, a, b) {
  let best = 0, bestD = Infinity;
  for (let c = 0; c * 3 < palette.length; c++) {
    const dL = L - palette[c * 3], da = a - palette[c * 3 + 1], db = b - palette[c * 3 + 2];
    const d = dL * dL + da * da + db * db;
    if (d < bestD) { bestD = d; best = c; }
  }
  return best;
}

const MAX_SAMPLES = 40000;

/**
 * Pick `n` colours from the subject's pixels: k-means in Lab with a fixed seed.
 * Named c1…cN, darkest first.
 * @param {import("./lab.js").LabImage} lab @param {import("./morph.js").Mask} mask
 * @returns {TraceColor[]}
 */
export function autoPalette(lab, mask, n) {
  let count = 0;
  for (let i = 0; i < mask.bits.length; i++) count += mask.bits[i];
  const stride = Math.max(1, Math.ceil(count / MAX_SAMPLES));
  const pts = new Float32Array(Math.ceil(count / stride) * 3);
  let seen = 0, o = 0;
  for (let i = 0; i < mask.bits.length; i++) {
    if (!mask.bits[i]) continue;
    if (seen++ % stride === 0) { pts[o++] = lab.lab[i * 3]; pts[o++] = lab.lab[i * 3 + 1]; pts[o++] = lab.lab[i * 3 + 2]; }
  }
  const { centers } = kmeans(pts, 3, n, { seed: 1, rounds: 20 });
  const found = [];
  for (let c = 0; c < n; c++) found.push([centers[c * 3], centers[c * 3 + 1], centers[c * 3 + 2]]);
  found.sort((p, q) => p[0] - q[0] || p[1] - q[1] || p[2] - q[2]);
  return found.map((c, i) => ({ name: `c${i + 1}`, hex: labToHex(c) }));
}
