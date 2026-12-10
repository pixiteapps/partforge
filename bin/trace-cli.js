// The `trace` and `trace-edit` verbs: files in, files out, round the pure
// tracer in src/framework/trace/. Loaded by bin/cli.js on demand, so no other
// verb pays for it.
//
// A trace is three files beside each other:
//   <base>.vector.json   the partforge-vector document a part reads with k.vector2d
//   <base>.trace.json    the recipe: every input and the list of edits (the source of truth)
//   <base>.trace.png     the outlines filled in flat colour, to look at

import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { PNG } from "pngjs";
import { sniffMediaType } from "../src/framework/ingest/sniff.js";
import { traceImage } from "../src/framework/trace/index.js";
import { NONE } from "../src/framework/trace/label-map.js";
import { downscale, rgbOfHex } from "../src/framework/trace/lab.js";
import { parseColors } from "../src/framework/trace/palette.js";
import { normalizeRecipe } from "../src/framework/trace/recipe.js";

const TRACE_USAGE = [
  "usage: partforge trace <image.png> --out <base> --colors name=#rrggbb,name=#rrggbb,…|auto:N",
  "         [--subject all|x,y:x,y:x,y|mask:<file.png>] [--no-refine]",
  "         [--width mm] [--min-feature mm] [--smooth mm] [--preview-overlay] [--json]",
  "       partforge trace --recipe <base>.trace.json [--reset] [--accept-source] [any option above]",
].join("\n");

const RECIPE_EXT = ".trace.json";
const LISTED_REGIONS = 40;
const refuse = (what) => { throw new Error(`trace: ${what}`); };
const slash = (p) => p.split("\\").join("/");

/** Read a PNG file as RGBA pixels. Any other kind of file is refused by name. */
function readPixels(path, what) {
  let bytes;
  try { bytes = readFileSync(path); } catch (e) { refuse(`cannot read ${what} "${path}": ${e.code ?? e.message}`); }
  const type = sniffMediaType(bytes);
  if (type !== "image/png") {
    refuse(type?.startsWith("image/")
      ? `${type} images can't be read headlessly — only a browser can decode them. Convert "${path}" to PNG first (drop it onto the app's Image control, or use any image tool), then trace the PNG.`
      : `"${path}" is not a PNG${type ? ` (it looks like ${type})` : ""}; trace reads PNG images`);
  }
  let png;
  try { png = PNG.sync.read(bytes); } catch (e) { refuse(`"${path}" is not a PNG that can be read: ${e.message}`); }
  return { bytes, pixels: { width: png.width, height: png.height, data: new Uint8Array(png.data) } };
}

const hashOf = (bytes) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;

/** `--subject`: `all`, `mask:<file>`, or `x,y:x,y:x,y` as fractions of the image. */
function parseSubject(text, recipeDir) {
  if (text === "all") return "all";
  if (text.startsWith("mask:")) {
    const file = text.slice(5);
    if (!file) refuse("--subject got an empty mask file; give mask:<file.png>");
    return { mask: slash(relative(recipeDir, resolve(file))) };
  }
  const outline = text.split(":").map((item, i) => {
    const parts = item.split(",");
    const point = parts.map(Number);
    if (parts.length !== 2 || parts.some((s) => s.trim() === "") || !point.every(Number.isFinite)) {
      refuse(`--subject point ${i + 1} is "${item}"; a point is x,y as fractions of the image (0,0 top left, 1,1 bottom right), and points are joined by ":"`);
    }
    return point;
  });
  return { outline };
}

const sizeFlag = (text, option) => {
  const n = Number(text);
  if (text.trim() === "" || !Number.isFinite(n)) refuse(`${option} "${text}" is not a size; give millimetres`);
  return n;
};

/**
 * Read a recipe and the images it names.
 * @param {string} recipePath `<base>.trace.json`
 * @param {{ acceptSource?: boolean }} [options]
 * @returns {{ base: string, recipe: object, sourcePath: string }}
 */
export function readRecipe(recipePath, { acceptSource = false } = {}) {
  if (!recipePath.endsWith(RECIPE_EXT)) refuse(`"${recipePath}" is not a recipe; a recipe is named <base>${RECIPE_EXT}`);
  let recipe;
  try { recipe = JSON.parse(readFileSync(recipePath, "utf8")); } catch (e) { refuse(`cannot read the recipe "${recipePath}": ${e.code ?? e.message}`); }
  recipe = normalizeRecipe(recipe);
  const sourcePath = resolve(dirname(recipePath), recipe.source);
  let bytes;
  try { bytes = readFileSync(sourcePath); } catch (e) { refuse(`cannot read the source image "${sourcePath}" that the recipe names: ${e.code ?? e.message}`); }
  const hash = hashOf(bytes);
  if (recipe.sourceHash && recipe.sourceHash !== hash && !acceptSource) {
    refuse(`${sourcePath} has changed since this recipe was written, so its edits may no longer point at the same regions. Pass --accept-source to trace the new image with this recipe, or put the old image back.`);
  }
  recipe.sourceHash = hash;
  return { base: recipePath.slice(0, -RECIPE_EXT.length), recipe, sourcePath };
}

/** Run a recipe: read its images and trace. */
export function runRecipe(base, recipe) {
  const dir = dirname(resolve(`${base}${RECIPE_EXT}`));
  const sourcePath = resolve(dir, recipe.source);
  const { pixels } = readPixels(sourcePath, "the source image");
  const extra = {};
  if (typeof recipe.subject === "object" && "mask" in recipe.subject) {
    extra.maskPixels = readPixels(resolve(dir, recipe.subject.mask), "the mask").pixels;
  }
  return { result: traceImage(pixels, recipe, extra), pixels };
}

const toPng = ({ width, height, data }) => {
  const png = new PNG({ width, height });
  png.data.set(data);
  return PNG.sync.write(png);
};

/** The source at 40% over white, with each region's edge drawn in its colour. */
function overlayOf(source, result) {
  const px = downscale(source, Math.max(result.labelMap.width, result.labelMap.height));
  const { width, height, labels } = result.labelMap;
  const rgb = result.recipe.colors.map((c) => rgbOfHex(c.hex));
  const data = new Uint8Array(width * height * 4);
  const other = (x, y, l) => x < 0 || y < 0 || x >= width || y >= height || labels[y * width + x] !== l;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x, l = labels[i];
      const edge = l !== NONE && (other(x - 1, y, l) || other(x + 1, y, l) || other(x, y - 1, l) || other(x, y + 1, l));
      for (let c = 0; c < 3; c++) data[i * 4 + c] = edge ? rgb[l][c] : Math.round(255 - 0.4 * (255 - px.data[i * 4 + c]));
      data[i * 4 + 3] = 255;
    }
  }
  return { width, height, data };
}

/**
 * Write a trace's files.
 * @param {string} base
 * @param {import("../src/framework/trace/index.js").TraceResult} result
 * @param {{ overlayFrom?: object }} [options] the source pixels, to write the overlay too
 * @returns {{ vector: string, recipe: string, preview: string, overlay?: string }}
 */
export function writeTrace(base, result, { overlayFrom } = {}) {
  const files = { vector: `${base}.vector.json`, recipe: `${base}${RECIPE_EXT}`, preview: `${base}.trace.png` };
  mkdirSync(dirname(resolve(files.vector)), { recursive: true });
  writeFileSync(files.vector, `${JSON.stringify(result.document)}\n`);
  writeFileSync(files.recipe, `${JSON.stringify(result.recipe, null, 2)}\n`);
  writeFileSync(files.preview, toPng(result.preview));
  if (overlayFrom) {
    files.overlay = `${base}.trace.overlay.png`;
    writeFileSync(files.overlay, toPng(overlayOf(overlayFrom, result)));
  }
  return files;
}

/** Print what a trace made: one JSON object, or tables for a person. */
export function printTrace(result, files, json, extra = {}) {
  const { palette, regions, totals, warnings, recipe } = result;
  if (json) {
    console.log(JSON.stringify({ files, palette, regions, totals, warnings, recipe, ...extra }, null, 2));
    return;
  }
  console.log(`palette (${recipe.widthMm} mm wide, smallest feature ${recipe.minFeatureMm} mm, smooth ${recipe.smoothMm} mm):`);
  for (const c of palette) {
    console.log(`  ${c.name.padEnd(12)} ${c.hex}  ${(c.share * 100).toFixed(1).padStart(5)}%  ${c.regions} region${c.regions === 1 ? "" : "s"}`);
  }
  console.log(`regions (${regions.length}; largest first; an id holds until the next trace or edit):`);
  for (const g of regions.slice(0, LISTED_REGIONS)) {
    console.log(`  ${String(g.id).padStart(3)}  ${g.color.padEnd(12)} ${g.areaMm2.toFixed(1).padStart(8)} mm²  ${g.widthMm.toFixed(1).padStart(5)} mm wide  at ${g.at[0].toFixed(3)},${g.at[1].toFixed(3)}`);
  }
  if (regions.length > LISTED_REGIONS) console.log(`  … and ${regions.length - LISTED_REGIONS} smaller (--json lists every one)`);
  console.log(`totals: ${totals.outlines} outlines, ${totals.points} points${totals.unsimplified ? `, ${totals.unsimplified} boundaries kept unsimplified` : ""}`);
  for (const line of extra.skipped ?? []) console.log(`skipped: ${line}`);
  for (const w of warnings) console.error(`warning: ${w}`);
  console.log(`wrote ${Object.values(files).join(", ")}`);
}

/** What the trace options on a command line change in a recipe. */
function overrides(flags, recipeDir, current) {
  const out = {};
  if (flags.colors != null) {
    const parsed = parseColors(flags.colors);
    out.colors = parsed.colors ?? { auto: parsed.auto };
  }
  if (flags.subject != null) out.subject = parseSubject(flags.subject, recipeDir);
  if (flags["no-refine"]) {
    const subject = out.subject ?? current?.subject;
    if (subject && typeof subject === "object" && "outline" in subject) out.subject = { ...subject, refine: false };
  }
  if (flags.width != null) out.widthMm = sizeFlag(flags.width, "--width");
  if (flags["min-feature"] != null) out.minFeatureMm = sizeFlag(flags["min-feature"], "--min-feature");
  if (flags.smooth != null) out.smoothMm = sizeFlag(flags.smooth, "--smooth");
  return out;
}

/**
 * `partforge trace`.
 * @param {string[]} args
 * @param {{ parse: Function, crash: Function, die: Function }} host bin/cli.js's helpers
 */
export async function runTrace(args, { parse, crash, die }) {
  const { values: flags, positionals } = parse(args, {
    out: { type: "string" }, colors: { type: "string" }, subject: { type: "string" },
    "no-refine": { type: "boolean" }, width: { type: "string" }, "min-feature": { type: "string" },
    smooth: { type: "string" }, "preview-overlay": { type: "boolean" }, json: { type: "boolean" },
    recipe: { type: "string" }, reset: { type: "boolean" }, "accept-source": { type: "boolean" },
  }, TRACE_USAGE);
  try {
    let base, recipe;
    if (flags.recipe) {
      if (positionals.length) die(`trace --recipe takes no image: the recipe names it\n${TRACE_USAGE}`);
      const read = readRecipe(flags.recipe, { acceptSource: flags["accept-source"] });
      base = flags.out ?? read.base;
      const dir = dirname(resolve(`${base}${RECIPE_EXT}`));
      recipe = { ...read.recipe, source: slash(relative(dir, read.sourcePath)) };
      if (flags.out && typeof recipe.subject === "object" && "mask" in recipe.subject) {
        recipe.subject = { mask: slash(relative(dir, resolve(dirname(flags.recipe), recipe.subject.mask))) };
      }
      Object.assign(recipe, overrides(flags, dir, recipe));
      if (flags.reset) recipe.edits = [];
    } else {
      const [image] = positionals;
      if (!image) die(TRACE_USAGE);
      if (!flags.out) die(`trace writes files, so it needs a destination — pass --out <base>\n${TRACE_USAGE}`);
      if (flags.colors == null) die(`trace needs the colours to reduce the image to — pass --colors name=#rrggbb,name=#rrggbb,… or --colors auto:N\n${TRACE_USAGE}`);
      base = flags.out.endsWith(RECIPE_EXT) ? flags.out.slice(0, -RECIPE_EXT.length) : flags.out;
      const dir = dirname(resolve(`${base}${RECIPE_EXT}`));
      const { bytes } = readPixels(image, "the image");
      recipe = { source: slash(relative(dir, resolve(image))), sourceHash: hashOf(bytes), ...overrides(flags, dir) };
    }
    recipe = normalizeRecipe(recipe);
    const { result, pixels } = runRecipe(base, recipe);
    const files = writeTrace(base, result, { overlayFrom: flags["preview-overlay"] ? pixels : undefined });
    printTrace(result, files, flags.json);
  } catch (e) {
    fail("trace", e, flags.json, crash);
  }
}

/** Hand a failure to the CLI's crash contract; a person does not need the verb twice. */
export function fail(verb, e, json, crash) {
  if (!json && typeof e?.message === "string" && e.message.startsWith("trace: ")) {
    e = new Error(e.message.slice("trace: ".length));
  }
  crash(verb, e, Boolean(json));
}
