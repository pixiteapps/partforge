// The recipe of a trace: every input and the list of edits. It is the source
// of truth; the vector document and the preview are made from it and the
// source image, and can be made again.
//
// A refusal names the CLI option the value came from, since the CLI is how an
// agent writes a recipe.

import { validateEdit } from "./edits.js";
import { checkAuto, normalizeColors } from "./palette.js";

export const RECIPE_FORMAT = "partforge-trace";
export const RECIPE_VERSION = 1;
export const DEFAULT_WIDTH_MM = 100;

/** @typedef {import("./palette.js").TraceColor} TraceColor */
/** @typedef {[number, number]} Frac */
/**
 * @typedef {object} Recipe
 * @property {"partforge-trace"} format
 * @property {1} version
 * @property {string} source the image, as a path relative to the recipe
 * @property {string} sourceHash `sha256:<hex>` of the image file
 * @property {string} [maskHash] `sha256:<hex>` of the mask file, when the subject is a mask
 * @property {TraceColor[] | { auto: number }} colors
 * @property {"all" | { outline: Frac[], refine: boolean } | { mask: string }} subject
 * @property {number} widthMm
 * @property {number} minFeatureMm
 * @property {number} smoothMm
 * @property {object[]} edits
 */

const KEYS = new Set(["format", "version", "source", "sourceHash", "maskHash", "colors", "subject", "widthMm", "minFeatureMm", "smoothMm", "edits"]);
const show = (v) => (typeof v === "number" ? String(v) : JSON.stringify(v));
const round6 = (v) => Math.round(v * 1e6) / 1e6;
const refuse = (what) => { throw new Error(`trace: ${what}`); };

/** Check one `[x, y]` place given as fractions of the image. */
export function isFrac(p) {
  return Array.isArray(p) && p.length === 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]);
}

/** Check an outline of fractions; `option` names where it came from. Returns a copy. */
export function checkOutline(outline, option) {
  if (!Array.isArray(outline)) refuse(`${option} is not a list of points; give x,y:x,y:x,y as fractions of the image`);
  outline.forEach((p, i) => {
    if (!isFrac(p)) refuse(`${option} point ${i + 1} is ${show(p)}; a point is x,y as fractions of the image (0,0 top left, 1,1 bottom right)`);
  });
  if (outline.length < 3) refuse(`${option} has ${outline.length} points; an outline needs at least 3`);
  return outline.map(([x, y]) => [x, y]);
}

function normalizeSubject(subject) {
  if (subject == null || subject === "all") return "all";
  if (typeof subject === "object" && !Array.isArray(subject)) {
    if ("outline" in subject) {
      return { outline: checkOutline(subject.outline, "--subject"), refine: subject.refine !== false };
    }
    if ("mask" in subject) {
      if (typeof subject.mask !== "string" || !subject.mask) refuse(`--subject got an empty mask file; give mask:<file.png>`);
      return { mask: subject.mask };
    }
  }
  return refuse(`--subject ${show(subject)} is not a subject; give all, an outline (x,y:x,y:x,y as fractions of the image) or mask:<file.png>`);
}

/**
 * Fill a recipe's defaults and check every field. Returns a new recipe; the
 * input is not changed. Throws `trace: …`.
 * @returns {Recipe}
 */
export function normalizeRecipe(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) refuse("the recipe is not an object");
  for (const key of Object.keys(input)) if (!KEYS.has(key)) refuse(`the recipe has an unknown key "${key}"`);
  if (input.format != null && input.format !== RECIPE_FORMAT) {
    refuse(`the recipe has format ${show(input.format)}; expected "${RECIPE_FORMAT}"`);
  }
  if (input.version != null && input.version !== RECIPE_VERSION) {
    refuse(`the recipe is version ${show(input.version)}; this build reads version ${RECIPE_VERSION} — upgrade partforge, or trace the image again`);
  }
  if (typeof input.source !== "string" || !input.source) refuse("the recipe has no `source` (the image it was traced from)");
  if (input.edits != null && !Array.isArray(input.edits)) refuse("the recipe's `edits` is not a list");

  let colors;
  if (Array.isArray(input.colors)) colors = normalizeColors(input.colors);
  else if (input.colors && typeof input.colors === "object" && "auto" in input.colors) colors = { auto: checkAuto(input.colors.auto) };
  else refuse(`--colors got ${show(input.colors)}; give name=#rrggbb,name=#rrggbb,… (2 to 8 colours) or auto:N (auto:2 to auto:8)`);

  const size = (value, option, fallback, zeroOk) => {
    if (value == null) return fallback;
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || (!zeroOk && value === 0)) {
      refuse(`${option} ${show(value)} is not a size; give millimetres${zeroOk ? ", 0 or over" : " over 0"}`);
    }
    return value;
  };
  const widthMm = size(input.widthMm, "--width", DEFAULT_WIDTH_MM, false);
  const minFeatureMm = size(input.minFeatureMm, "--min-feature", round6(widthMm * 0.01), false);
  const smoothMm = size(input.smoothMm, "--smooth", round6(minFeatureMm / 2), true);

  const subject = normalizeSubject(input.subject);
  const masked = typeof subject === "object" && "mask" in subject;
  return {
    format: RECIPE_FORMAT,
    version: RECIPE_VERSION,
    source: input.source,
    sourceHash: typeof input.sourceHash === "string" ? input.sourceHash : "",
    // The mask file's hash, kept only while the subject is a mask.
    ...(masked && typeof input.maskHash === "string" && input.maskHash ? { maskHash: input.maskHash } : {}),
    colors,
    subject,
    widthMm,
    minFeatureMm,
    smoothMm,
    edits: (input.edits ?? []).map((e, i) => {
      validateEdit(e, Array.isArray(colors) ? colors : null, i);
      return JSON.parse(JSON.stringify(e));
    }),
  };
}
