// Edits to a trace. Each is one entry in the recipe's `edits`; it changes the
// colour map after cleaning, and the outlines are then traced again from the
// whole map. So colours still tile after any edit, with no special case.
//
// A place is given as fractions of the image, origin top left: `at` is one
// point and picks the region under it; `within` is an outline and picks the
// pixels inside it. Places, not region ids: an id holds for one run only, a
// place still means the same thing after the trace is run again at another
// size or detail.
//
// Edits are not cleaned afterwards: a spot an agent recolours stays, however
// small.

import { NONE, absorb, majority, regionsOf } from "./label-map.js";
import { maskFromOutline } from "./subject.js";

/** @typedef {import("./index.js").LabelMap} LabelMap */
/** @typedef {import("./index.js").Frac} Frac */
/**
 * @typedef {{ op: "recolor", at?: Frac, within?: Frac[], to: string }
 *   | { op: "erase", at?: Frac, within?: Frac[] }
 *   | { op: "fill", at?: Frac, within?: Frac[], to: string }
 *   | { op: "despeckle", belowMm: number, color?: string }
 *   | { op: "smooth", byMm: number, within?: Frac[] }
 *   | { op: "merge", from: string, to: string }} Edit
 */

/** Each edit and the keys it takes. */
export const EDIT_OPS = {
  recolor: ["at", "within", "to"],
  erase: ["at", "within"],
  fill: ["at", "within", "to"],
  despeckle: ["belowMm", "color"],
  smooth: ["byMm", "within"],
  merge: ["from", "to"],
};
const PLACED = new Set(["recolor", "erase", "fill"]);
const SMOOTH_MIN = 3, SMOOTH_MAX = 15;

const show = (v) => JSON.stringify(v);
const isPoint = (p) => Array.isArray(p) && p.length === 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]);

/**
 * Check an edit's shape, and its colour names when the colours are known.
 * Throws `trace: edit <op>: …`, or `trace: edit <n> (<op>): …` with `index`.
 * @param {Edit} edit @param {{ name: string }[] | null} [colors] @param {number} [index] 0-based place in the recipe
 */
export function validateEdit(edit, colors, index) {
  const op = edit && typeof edit === "object" ? String(edit.op) : String(edit);
  const refuse = (what) => { throw new Error(`trace: edit ${index == null ? op : `${index + 1} (${op})`}: ${what}`); };
  const keys = EDIT_OPS[op];
  if (!keys || !Object.hasOwn(EDIT_OPS, op)) refuse(`there is no such edit; the edits are ${Object.keys(EDIT_OPS).join(", ")}`);
  for (const key of Object.keys(edit)) {
    if (key !== "op" && !keys.includes(key)) refuse(`has an unknown key "${key}"; it takes ${keys.map((k) => `\`${k}\``).join(", ")}`);
  }
  const outline = (within) => {
    if (!Array.isArray(within)) refuse("`within` is not a list of points; an outline is x,y:x,y:x,y as fractions of the image");
    within.forEach((p, i) => { if (!isPoint(p)) refuse(`\`within\` point ${i + 1} is ${show(p)}; a place is x,y as fractions of the image`); });
    if (within.length < 3) refuse(`\`within\` has ${within.length} points; an outline needs at least 3`);
  };
  const color = (name, key) => {
    if (typeof name !== "string" || !name) refuse(`\`${key}\` is ${show(name)}; give a colour's name`);
    if (Array.isArray(colors) && !colors.some((c) => c.name === name)) {
      refuse(`there is no colour "${name}"; the colours are ${colors.map((c) => c.name).join(", ")}`);
    }
  };
  const size = (key) => {
    if (typeof edit[key] !== "number" || !Number.isFinite(edit[key]) || edit[key] <= 0) refuse(`needs \`${key}\`, a size in millimetres over 0`);
  };

  if (PLACED.has(op)) {
    if (edit.at != null && edit.within != null) refuse("takes `at` or `within`, not both");
    if (edit.at == null && edit.within == null) refuse("needs a place: `at` (one point) or `within` (an outline)");
    if (edit.at != null) {
      if (!isPoint(edit.at)) refuse(`\`at\` is ${show(edit.at)}; a place is x,y as fractions of the image (0,0 top left, 1,1 bottom right)`);
      if (edit.at[0] < 0 || edit.at[0] > 1 || edit.at[1] < 0 || edit.at[1] > 1) refuse(`\`at\` is ${show(edit.at)}, outside the image; a place is x,y from 0 to 1`);
    } else outline(edit.within);
    if (op !== "erase") {
      if (edit.to == null) refuse("needs `to`, the colour to give it");
      color(edit.to, "to");
    }
  } else if (op === "despeckle") {
    size("belowMm");
    if (edit.color != null) color(edit.color, "color");
  } else if (op === "smooth") {
    size("byMm");
    if (edit.within != null) outline(edit.within);
  } else {
    if (edit.from == null || edit.to == null) refuse("needs `from` and `to`, two colours");
    color(edit.from, "from");
    color(edit.to, "to");
    if (edit.from === edit.to) refuse(`\`from\` and \`to\` are both "${edit.to}"`);
  }
}

/** The 4-connected region holding pixel `start`, as a list of pixel indexes, and whether it touches the image's border. */
function regionAt(map, start) {
  const { width, height, labels } = map;
  const label = labels[start];
  const seen = new Uint8Array(width * height);
  const cells = [start];
  seen[start] = 1;
  let border = false;
  for (let k = 0; k < cells.length; k++) {
    const i = cells[k], x = i % width, y = (i / width) | 0;
    if (x === 0 || y === 0 || x === width - 1 || y === height - 1) border = true;
    const visit = (j) => { if (!seen[j] && labels[j] === label) { seen[j] = 1; cells.push(j); } };
    if (x > 0) visit(i - 1);
    if (x < width - 1) visit(i + 1);
    if (y > 0) visit(i - width);
    if (y < height - 1) visit(i + width);
  }
  return { cells, border };
}

/**
 * Apply one edit to a colour map. The map given is not changed.
 * @param {LabelMap} map @param {Edit} edit checked by `validateEdit`
 * @param {{ colors: { name: string }[], mmPerPx: number, alpha: import("./morph.js").Mask }} ctx
 *   `alpha` is 1 where the source image is opaque: `fill` sets no other pixel
 * @returns {{ map: LabelMap, changed: number, reason?: string }} `changed` is the pixel
 *   count; 0 means the edit did nothing, and `reason` says why
 */
export function applyEdit(map, edit, { colors, mmPerPx, alpha }) {
  const { width, height } = map;
  const index = (name) => colors.findIndex((c) => c.name === name);
  const nothing = (reason) => ({ map, changed: 0, reason });
  const done = (labels) => {
    let changed = 0;
    for (let i = 0; i < labels.length; i++) if (labels[i] !== map.labels[i]) changed++;
    return changed ? { map: { width, height, labels }, changed } : nothing("nothing changed");
  };

  if (PLACED.has(edit.op)) {
    const fill = edit.op === "fill";
    const to = edit.op === "erase" ? NONE : index(edit.to);
    const labels = new Uint8Array(map.labels);
    let cells;
    if (edit.at) {
      const x = Math.min(width - 1, Math.floor(edit.at[0] * width)), y = Math.min(height - 1, Math.floor(edit.at[1] * height));
      const start = y * width + x;
      const empty = map.labels[start] === NONE;
      if (!fill && empty) return nothing("nothing there; use fill");
      if (fill && !empty) return nothing(`that place is already coloured; use recolor`);
      if (!fill && map.labels[start] === to) return nothing(`that region is already "${edit.to}"`);
      const region = regionAt(map, start);
      if (fill && region.border) return nothing("that is the outside, not a hole; use within");
      cells = region.cells;
    } else {
      const inside = maskFromOutline(width, height, edit.within).bits;
      cells = [];
      for (let i = 0; i < inside.length; i++) if (inside[i] && (map.labels[i] === NONE) === fill) cells.push(i);
      if (!cells.length) return nothing(fill ? "nothing empty inside that outline; use recolor" : "nothing there; use fill");
    }
    let opaque = 0;
    for (const i of cells) {
      if (fill && !alpha.bits[i]) continue;
      opaque++;
      labels[i] = to;
    }
    if (!opaque) return nothing("the source image is transparent there, and a transparent pixel is never subject");
    return done(labels);
  }

  if (edit.op === "despeckle") {
    const only = edit.color == null ? -1 : index(edit.color);
    const belowPx = edit.belowMm / mmPerPx;
    const { ids, regions } = regionsOf(map);
    const narrow = regions.filter((r) => r.label !== NONE && (only < 0 || r.label === only) && r.widthPx < belowPx).map((r) => r.id);
    if (!narrow.length) return nothing(`no region${only < 0 ? "" : ` of "${edit.color}"`} is narrower than ${edit.belowMm} mm`);
    return done(absorb(map, ids, narrow).labels);
  }

  if (edit.op === "smooth") {
    const px = edit.byMm / mmPerPx;
    const size = Math.max(SMOOTH_MIN, Math.min(SMOOTH_MAX, 2 * Math.floor(px / 2) + 1));
    const within = edit.within ? maskFromOutline(width, height, edit.within) : undefined;
    return done(majority(map, size, within).labels);
  }

  const from = index(edit.from), to = index(edit.to);
  const labels = new Uint8Array(map.labels);
  for (let i = 0; i < labels.length; i++) if (labels[i] === from) labels[i] = to;
  const got = done(labels);
  return got.changed ? got : nothing(`there is no "${edit.from}" left to merge`);
}
