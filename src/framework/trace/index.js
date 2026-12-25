// partforge's image tracer: a photo to colour regions that TILE.
//
// `traceImage(pixels, recipe)` reduces an image to a few chosen colours and
// returns a `partforge-vector` document with one named shape per colour, which
// `k.vector2d` reads. Colours that touch share their boundary points, so their
// extruded bodies neither overlap nor leave a gap.
//
// The agent makes the choices (which colours, how much detail, where the
// subject is, what to change); this does the pixels. The steps:
//
//   1. scale      an image over 1024 px on a side is reduced, by area averaging
//   2. subject    the mask of what is traced (subject.js)
//   3. smooth     a 3×3 median in Lab: sensor noise goes, edges stay
//   4. label      each subject pixel gets the nearest palette colour: the COLOUR MAP
//   5. clean      nothing narrower than the smallest feature (label-map.js)
//   6. edits      the recipe's edits, in order (edits.js)
//   7. trace      the colour map to outlines on the pixel-corner grid (outline.js)
//   8. write      the document, the preview and the region list
//
// Everything here is a pure function of the pixels and the recipe: no DOM, no
// node:, no clock, no Math.random. The same recipe and pixels give the same
// document. PNG decoding and files are the caller's (bin/trace-cli.js).

import { applyEdit, validateEdit } from "./edits.js";
import { downscale, labToHex, medianLab, rgbOfHex, rgbToLab } from "./lab.js";
import { NONE, cleanLabels, labelPixels, regionsOf } from "./label-map.js";
import { countBits } from "./morph.js";
import { traceOutlines } from "./outline.js";
import { SILHOUETTE, autoPalette, paletteLab } from "./palette.js";
import { fillRings } from "./preview.js";
import { normalizeRecipe } from "./recipe.js";
import { applyAlpha, maskFromOutline, maskFromPixels, refineSubject } from "./subject.js";

/** @typedef {{ width: number, height: number, data: Uint8Array | Uint8ClampedArray }} Pixels   RGBA, 4 bytes a pixel */
/** @typedef {{ width: number, height: number, lab: Float32Array }} LabImage                   3 floats a pixel */
/** @typedef {{ width: number, height: number, bits: Uint8Array }} Mask                        1 = subject */
/** @typedef {{ width: number, height: number, labels: Uint8Array }} LabelMap                  colour index, or NONE */
/** @typedef {{ name: string, hex: string }} TraceColor */
/** @typedef {[number, number]} Frac                                                           image fractions */
/** @typedef {import("./recipe.js").Recipe} Recipe */
/** @typedef {{ id: number, color: string, areaMm2: number, widthMm: number, at: Frac }} RegionFact */
/**
 * @typedef {object} TraceResult
 * @property {object} document the `partforge-vector` document
 * @property {Recipe} recipe the recipe as used; `auto:N` is replaced by the colours chosen
 * @property {Pixels} preview the outlines filled in flat colour, at the traced size
 * @property {RegionFact[]} regions largest first; an id holds for this run only
 * @property {{ name: string, hex: string, share: number, regions: number }[]} palette
 * @property {{ outlines: number, points: number, unsimplified: number }} totals
 * @property {string[]} warnings
 * @property {{ index: number, edit: object, reason: string }[]} skipped edits that changed nothing this run; they stay in the recipe
 * @property {{ index: number, changed: number, regionsBefore: number, regionsAfter: number } | null} lastEdit
 *   what the recipe's last edit changed (pixels, and the count of coloured regions); null with no edits or when it was skipped
 * @property {LabelMap} labelMap the cleaned, edited colour map
 * @property {number} mmPerPx
 */

/** The longest side an image is traced at. */
export const MAX_SIDE = 1024;
/** The shortest side an image may have. */
export const MIN_SIDE = 8;
/**
 * Over this many outlines a trace warns. Measured by scripts/time-trace-outlines.mjs:
 * fetching and extruding every colour of a 2,000-outline document takes 0.4 s on
 * Manifold (1 s at 5,000) and 2.8 s on OCCT, which a STEP export runs on.
 */
export const MANY_OUTLINES = 2000;
const SMALL_SHARE = 0.01;
const TIGHT_OUTLINE_SHARE = 0.2;

const refuse = (what) => { throw new Error(`trace: ${what}`); };
const round = (v, places) => { const f = 10 ** places; return Math.round(v * f) / f + 0; };

const colouredRegions = (map) => regionsOf(map).regions.filter((r) => r.label !== NONE).length;

/** How much of the subject's edge lies on the edge of the outline it was cut from. */
function shareOnLimit(subject, limit) {
  const { width, height } = subject;
  const off = (m, x, y) => x < 0 || y < 0 || x >= width || y >= height || !m.bits[y * width + x];
  const edge = (m, x, y) => off(m, x - 1, y) || off(m, x + 1, y) || off(m, x, y - 1) || off(m, x, y + 1);
  let edges = 0, onLimit = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!subject.bits[y * width + x] || !edge(subject, x, y)) continue;
      edges++;
      // The image's own border is not the outline: a subject cropped by the picture is not a tight outline.
      const inside = x > 0 && y > 0 && x < width - 1 && y < height - 1;
      if (inside && edge(limit, x, y)) onLimit++;
    }
  }
  return edges ? onLimit / edges : 0;
}

/** The colour of the subject pixel nearest in Lab to a palette colour. */
function nearestInSubject(lab, mask, target) {
  let best = -1, bestD = Infinity;
  for (let i = 0; i < mask.bits.length; i++) {
    if (!mask.bits[i]) continue;
    const dL = lab.lab[i * 3] - target[0], da = lab.lab[i * 3 + 1] - target[1], db = lab.lab[i * 3 + 2] - target[2];
    const d = dL * dL + da * da + db * db;
    if (d < bestD) { bestD = d; best = i; }
  }
  return labToHex([lab.lab[best * 3], lab.lab[best * 3 + 1], lab.lab[best * 3 + 2]]);
}

/**
 * Trace an image.
 * @param {Pixels} pixels the source image
 * @param {Recipe | object} recipe checked and completed by `normalizeRecipe`
 * @param {{ maskPixels?: Pixels }} [extra] the mask image, when the subject is `{ mask }`
 * @returns {TraceResult}
 */
export function traceImage(pixels, recipe, { maskPixels } = {}) {
  const given = recipe ?? {};
  recipe = normalizeRecipe(recipe);
  if (pixels.width < MIN_SIDE || pixels.height < MIN_SIDE) {
    refuse(`the image is ${pixels.width}×${pixels.height} px; it needs at least ${MIN_SIDE} px on each side`);
  }

  // 1. Scale.
  const px = downscale(pixels, MAX_SIDE);
  const { width, height } = px;
  const mmPerPx = recipe.widthMm / width;
  // The default smallest feature is 1% of the width, and never under a pixel:
  // a small image traces with no options, at the detail it has.
  const pixelMm = Math.ceil(mmPerPx * 1000 - 1e-9) / 1000;
  if (given.minFeatureMm == null && recipe.minFeatureMm < pixelMm) {
    recipe.minFeatureMm = pixelMm;
    if (given.smoothMm == null) recipe.smoothMm = Math.round(pixelMm * 5e5) / 1e6;
  }
  const minFeaturePx = recipe.minFeatureMm / mmPerPx;
  if (minFeaturePx < 1) {
    refuse(`--min-feature ${recipe.minFeatureMm} is under one pixel (${round(mmPerPx, 3)} mm) at --width ${recipe.widthMm}; give --min-feature ${pixelMm} or more, or an image with more pixels`);
  }
  const warnings = [];

  // 2. Subject. A transparent pixel is never subject, whatever the subject says.
  const { subject } = recipe;
  let mask, refined = false, limit = null;
  if (subject === "all") {
    mask = { width, height, bits: new Uint8Array(width * height).fill(1) };
  } else if ("mask" in subject) {
    if (!maskPixels) refuse(`--subject mask:${subject.mask} was not read: no mask pixels were given`);
    if (maskPixels.width !== pixels.width || maskPixels.height !== pixels.height) {
      refuse(`--subject mask:${subject.mask} is ${maskPixels.width}×${maskPixels.height} px but the image is ${pixels.width}×${pixels.height}; a mask has the image's size`);
    }
    mask = maskFromPixels(downscale(maskPixels, MAX_SIDE));
  } else {
    limit = applyAlpha(maskFromOutline(width, height, subject.outline), px);
    mask = limit;
    if (subject.refine && countBits(limit) > 0) { mask = refineSubject(px, limit); refined = true; }
  }
  mask = applyAlpha(mask, px);
  const subjectPx = countBits(mask);
  if (subjectPx === 0) {
    refuse(refined
      ? "the subject is empty after refinement; pass --no-refine, a closer --subject outline, or mask:<file>"
      : "the subject is empty: nothing opaque lies inside --subject");
  }
  if (refined) {
    const share = shareOnLimit(mask, limit);
    if (share > TIGHT_OUTLINE_SHARE) {
      warnings.push(`the subject lies on the --subject outline along ${Math.round(share * 100)}% of its edge; the outline is probably too tight (give it more room, or pass --no-refine)`);
    }
  }

  // 3–4. Smooth the colours and label.
  const lab = medianLab(rgbToLab(px));
  const colors = Array.isArray(recipe.colors) ? recipe.colors : autoPalette(lab, mask, recipe.colors.auto);
  const palette = paletteLab(colors);
  const labelled = labelPixels(lab, mask, palette);
  const matched = new Int32Array(colors.length);
  for (let i = 0; i < labelled.labels.length; i++) if (labelled.labels[i] !== NONE) matched[labelled.labels[i]]++;

  // 5–6. Clean, then the edits.
  const cleaned = cleanLabels(labelled, minFeaturePx);
  const kept = new Int32Array(colors.length);
  for (const l of cleaned.labels) if (l !== NONE) kept[l]++;
  let labelMap = cleaned;
  const skipped = [];
  let lastEdit = null;
  const alpha = applyAlpha({ width, height, bits: new Uint8Array(width * height).fill(1) }, px);
  recipe.edits.forEach((edit, index) => {
    validateEdit(edit, colors, index);
    const got = applyEdit(labelMap, edit, { colors, mmPerPx, alpha });
    lastEdit = null;
    if (!got.changed) { skipped.push({ index, edit, reason: got.reason }); return; }
    if (index === recipe.edits.length - 1) lastEdit = { index, changed: got.changed, regionsBefore: colouredRegions(labelMap), regionsAfter: 0 };
    labelMap = got.map;
  });

  // 7. Trace.
  const { shapes, silhouette, stats } = traceOutlines(labelMap, recipe.smoothMm / mmPerPx);
  if (shapes.size === 0 && labelMap !== cleaned) {
    refuse("no colour is left after the edits: the last erase or merge removed everything; undo it");
  }
  if (shapes.size === 0) {
    refuse(`no colour is left: every part of the subject is narrower than --min-feature ${recipe.minFeatureMm}; give a smaller --min-feature or a larger --width`);
  }

  // 8. The document: millimetres, centred on the origin, y up.
  const toMm = (ring) => {
    const out = [];
    for (const [x, y] of ring) {
      const p = [round((x - width / 2) * mmPerPx, 4), round((height / 2 - y) * mmPerPx, 4)];
      const last = out[out.length - 1];
      if (!last || last[0] !== p[0] || last[1] !== p[1]) out.push(p);
    }
    while (out.length > 1 && out[0][0] === out[out.length - 1][0] && out[0][1] === out[out.length - 1][1]) out.pop();
    return out;
  };
  const toShape = (regions) => {
    const out = [];
    for (const [outer, ...holes] of regions) {
      const points = toMm(outer);
      if (points.length < 3) continue;
      out.push({
        outer: { kind: "polygon", points },
        holes: holes.map(toMm).filter((h) => h.length >= 3).map((h) => ({ kind: "polygon", points: h })),
      });
    }
    return { role: "add", regions: out };
  };
  const doc = {
    format: "partforge-vector",
    version: 1,
    units: "mm",
    note: `Traced from ${recipe.source} by partforge trace. Change it with partforge trace-edit, not by hand: the recipe beside it is the source. Fetch one colour with { shape }, and the base under them with { shape: "${SILHOUETTE}" }.`,
    source: recipe.source,
    shapes: { [SILHOUETTE]: toShape(silhouette) },
  };

  // The facts the agent reads back.
  const live = new Int32Array(colors.length);
  const regionCount = new Int32Array(colors.length);
  const facts = [];
  for (const r of regionsOf(labelMap).regions) {
    if (r.label === NONE) continue;
    live[r.label] += r.area;
    regionCount[r.label]++;
    facts.push({ label: r.label, area: r.area, region: r });
  }
  let livePx = 0;
  for (const n of live) livePx += n;
  facts.sort((a, b) => b.area - a.area || a.region.id - b.region.id);
  const regions = facts.map(({ label, area, region }, i) => ({
    id: i + 1,
    color: colors[label].name,
    areaMm2: round(area * mmPerPx * mmPerPx, 2),
    widthMm: round(region.widthPx * mmPerPx, 2),
    at: [round((region.cx + 0.5) / width, 4), round((region.cy + 0.5) / height, 4)],
  }));

  if (lastEdit) lastEdit.regionsAfter = regions.length;

  const layers = [];
  colors.forEach((color, label) => {
    const own = shapes.get(label);
    if (own) {
      const shape = toShape(own);
      if (shape.regions.length) {
        doc.shapes[color.name] = shape;
        layers.push({ rgb: rgbOfHex(color.hex), regions: own });
      }
    }
    const share = live[label] / livePx;
    if (!doc.shapes[color.name]) {
      warnings.push(kept[label] > 0
        ? `colour "${color.name}" has no regions after the edits and was left out; a part that asks for { shape: "${color.name}" } will fail`
        : matched[label] > 0
        ? `colour "${color.name}" had ${matched[label]} px, all in parts narrower than --min-feature ${recipe.minFeatureMm}, and was left out; a part that asks for { shape: "${color.name}" } will fail`
        : `colour "${color.name}" has no regions and was left out; the nearest colour in the subject is ${nearestInSubject(lab, mask, [palette[label * 3], palette[label * 3 + 1], palette[label * 3 + 2]])}`);
    } else if (share < SMALL_SHARE) {
      warnings.push(`colour "${color.name}" is ${round(share * 100, 2)}% of the subject`);
    }
  });

  let outlines = 0;
  for (const own of shapes.values()) for (const region of own) outlines += region.length;
  if (outlines > MANY_OUTLINES) {
    warnings.push(`${outlines} outlines is a lot: a part builds every one, and a STEP export of ${MANY_OUTLINES} takes about 3 s; give a larger --min-feature or fewer colours`);
  }

  return {
    document: doc,
    recipe: { ...recipe, colors },
    preview: fillRings(width, height, layers),
    regions,
    palette: colors.map((c, label) => ({ name: c.name, hex: c.hex, share: round(live[label] / livePx, 4), regions: regionCount[label] })),
    totals: { outlines, points: stats.points, unsimplified: stats.unsimplified },
    warnings,
    skipped,
    lastEdit,
    labelMap,
    mmPerPx,
  };
}
