// The `trace` and `trace-edit` verbs: files in, files out, round the pure
// tracer in src/framework/trace/. Loaded by bin/cli.js on demand, so no other
// verb pays for it.
//
// A trace is three files beside each other:
//   <base>.vector.json   the partforge-vector document a part reads with k.vector2d
//   <base>.trace.json    the recipe: every input and the list of edits (the source of truth)
//   <base>.trace.png     the outlines filled in flat colour, to look at

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { PNG } from "pngjs";
import { sniffMediaType } from "../src/framework/ingest/sniff.js";
import { traceImage } from "../src/framework/trace/index.js";
import { NONE } from "../src/framework/trace/label-map.js";
import { validateEdit } from "../src/framework/trace/edits.js";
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
    refuse(`${sourcePath} has changed since this recipe was written, so its edits may no longer point at the same regions. Run partforge trace --recipe ${recipePath} --accept-source to trace the new image with this recipe, or put the old image back.`);
  }
  recipe.sourceHash = hash;
  if (recipe.maskHash) {
    const maskPath = resolve(dirname(recipePath), recipe.subject.mask);
    let mask;
    try { mask = readFileSync(maskPath); } catch (e) { refuse(`cannot read the mask "${maskPath}" that the recipe names: ${e.code ?? e.message}`); }
    if (hashOf(mask) !== recipe.maskHash && !acceptSource) {
      refuse(`${maskPath} has changed since this recipe was written, so its edits may no longer point at the same regions. Run partforge trace --recipe ${recipePath} --accept-source to trace with the new mask, or put the old mask back.`);
    }
  }
  return { base: recipePath.slice(0, -RECIPE_EXT.length), recipe, sourcePath };
}

/** Run a recipe: read its images and trace. */
export function runRecipe(base, recipe) {
  const dir = dirname(resolve(`${base}${RECIPE_EXT}`));
  const sourcePath = resolve(dir, recipe.source);
  const { pixels } = readPixels(sourcePath, "the source image");
  const extra = {};
  if (typeof recipe.subject === "object" && "mask" in recipe.subject) {
    const mask = readPixels(resolve(dir, recipe.subject.mask), "the mask");
    extra.maskPixels = mask.pixels;
    recipe = { ...recipe, maskHash: hashOf(mask.bytes) };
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
  if (overlayFrom) files.overlay = `${base}.trace.overlay.png`;
  // Everything is made and written under temporary names first, then moved into
  // place, so a failure part-way (a full disk, a path that cannot be written)
  // leaves the earlier trace whole.
  const data = {
    vector: `${JSON.stringify(result.document)}\n`,
    recipe: `${JSON.stringify(result.recipe, null, 2)}\n`,
    preview: toPng(result.preview),
    ...(overlayFrom ? { overlay: toPng(overlayOf(overlayFrom, result)) } : {}),
  };
  const temp = (key) => `${files[key]}.tmp`;
  const keys = Object.keys(data);
  try {
    for (const key of keys) writeFileSync(temp(key), data[key]);
    for (const key of keys) renameSync(temp(key), files[key]);
  } finally {
    for (const key of keys) rmSync(temp(key), { force: true });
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

/** Is there an overlay beside this trace already? Then it is made again with the rest, or it would show the old trace. */
const hasOverlay = (base) => existsSync(`${base}.trace.overlay.png`);

/** `--out`: the base, or the recipe file's own name. */
const baseOf = (out) => (out.endsWith(RECIPE_EXT) ? out.slice(0, -RECIPE_EXT.length) : out);

/** The edits and source hash of the recipe at a path; no edits when there is no recipe there. */
function earlierAt(recipePath) {
  if (!existsSync(recipePath)) return { edits: [] };
  let earlier;
  try {
    earlier = JSON.parse(readFileSync(recipePath, "utf8"));
  } catch (e) {
    refuse(`${recipePath} cannot be read (${e.code ?? e.message}), and tracing over it would lose any edits it holds. Repair it, pass --reset to replace it, or give another --out.`);
  }
  const { edits, sourceHash } = earlier ?? {};
  return { edits: Array.isArray(edits) ? edits : [], sourceHash: typeof sourceHash === "string" ? sourceHash : "" };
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
      base = flags.out ? baseOf(flags.out) : read.base;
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
      base = baseOf(flags.out);
      const dir = dirname(resolve(`${base}${RECIPE_EXT}`));
      const { bytes } = readPixels(image, "the image");
      recipe = { source: slash(relative(dir, resolve(image))), sourceHash: hashOf(bytes), ...overrides(flags, dir) };
      // A trace already at this base keeps its edits: tracing the image again
      // with another option must not throw work away. --reset drops them.
      const earlier = flags.reset ? { edits: [] } : earlierAt(`${base}${RECIPE_EXT}`);
      const kept = earlier.edits;
      if (kept.length && earlier.sourceHash && earlier.sourceHash !== recipe.sourceHash && !flags["accept-source"]) {
        refuse(`${base}${RECIPE_EXT} is a trace of another image and has ${kept.length} edit${kept.length === 1 ? "" : "s"}, which may not point at the same regions in this one. Pass --reset to drop ${kept.length === 1 ? "it" : "them"}, --accept-source to keep ${kept.length === 1 ? "it" : "them"}, or another --out.`);
      }
      if (kept.length) {
        recipe.edits = kept;
        console.error(`kept ${kept.length} edit${kept.length === 1 ? "" : "s"} from ${base}${RECIPE_EXT}; pass --reset to drop ${kept.length === 1 ? "it" : "them"}`);
      }
    }
    const { result, pixels } = runRecipe(base, recipe);
    const files = writeTrace(base, result, { overlayFrom: flags["preview-overlay"] || hasOverlay(base) ? pixels : undefined });
    printTrace(result, files, flags.json, { skipped: skippedLines(result) });
  } catch (e) {
    fail("trace", e, flags.json, crash);
  }
}

const EDIT_USAGE = [
  "usage: partforge trace-edit <base> recolor   (--at x,y | --within x,y:x,y:x,y) --to <colour>",
  "       partforge trace-edit <base> erase     (--at x,y | --within x,y:x,y:x,y)",
  "       partforge trace-edit <base> fill      (--at x,y | --within x,y:x,y:x,y) --to <colour>",
  "       partforge trace-edit <base> despeckle --below <mm> [--color <colour>]",
  "       partforge trace-edit <base> smooth    --by <mm> [--within x,y:x,y:x,y]",
  "       partforge trace-edit <base> merge     --from <colour> --to <colour>",
  "       partforge trace-edit <base> undo",
  "       (a place is fractions of the image: 0,0 top left, 1,1 bottom right; add --json for data)",
].join("\n");

// Each edit's flags: the ones it must have, the ones it may have, and how to say so.
const EDIT_FLAGS = {
  recolor: { place: true, needs: ["to"], takes: "--at or --within, and --to" },
  erase: { place: true, needs: [], takes: "--at or --within" },
  fill: { place: true, needs: ["to"], takes: "--at or --within, and --to" },
  despeckle: { needs: ["below"], may: ["color"], takes: "--below, and --color if only one colour's regions" },
  smooth: { needs: ["by"], may: ["within"], takes: "--by, and --within to smooth only inside an outline" },
  merge: { needs: ["from", "to"], takes: "--from and --to" },
  undo: { needs: [], takes: "no options" },
};
const EDIT_FLAG_NAMES = ["at", "within", "to", "from", "below", "by", "color"];

/** The edit a `trace-edit` command line asks for. Throws `trace-edit: …`. */
function editFromFlags(op, flags) {
  const no = (what) => { throw new Error(`trace-edit: ${what}`); };
  const spec = EDIT_FLAGS[op];
  if (!spec || !Object.hasOwn(EDIT_FLAGS, op)) no(`there is no edit "${op}"; the edits are ${Object.keys(EDIT_FLAGS).join(", ")}`);
  const allowed = new Set([...(spec.place ? ["at", "within"] : []), ...spec.needs, ...(spec.may ?? [])]);
  for (const name of EDIT_FLAG_NAMES) {
    if (flags[name] != null && !allowed.has(name)) no(`${op} does not take --${name}; ${op} takes ${spec.takes}`);
  }
  for (const name of spec.needs) if (flags[name] == null) no(`${op} needs --${name}; ${op} takes ${spec.takes}`);
  if (spec.place) {
    if (flags.at != null && flags.within != null) no(`${op} takes --at or --within, not both`);
    if (flags.at == null && flags.within == null) no(`${op} needs a place, --at x,y or --within x,y:x,y:x,y; ${op} takes ${spec.takes}`);
  }
  const points = (text, name) => text.split(":").map((item, i) => {
    const parts = item.split(",");
    const point = parts.map(Number);
    if (parts.length !== 2 || parts.some((t) => t.trim() === "") || !point.every(Number.isFinite)) {
      no(`--${name} point ${i + 1} is "${item}"; a place is x,y as fractions of the image (0,0 top left, 1,1 bottom right)`);
    }
    return point;
  });
  const mm = (text, name) => {
    const n = Number(text);
    if (text.trim() === "" || !Number.isFinite(n)) no(`--${name} "${text}" is not a size; give millimetres`);
    return n;
  };
  const edit = { op };
  if (flags.at != null) {
    const at = points(flags.at, "at");
    if (at.length !== 1) no(`--at takes one point, x,y; for an outline use --within`);
    edit.at = at[0];
  }
  if (flags.within != null) edit.within = points(flags.within, "within");
  if (flags.from != null) edit.from = flags.from;
  if (flags.to != null) edit.to = flags.to;
  if (flags.below != null) edit.belowMm = mm(flags.below, "below");
  if (flags.by != null) edit.byMm = mm(flags.by, "by");
  if (flags.color != null) edit.color = flags.color;
  return edit;
}

/**
 * `partforge trace-edit`: add one edit to a trace's recipe (or take the last
 * one off) and make the three files again. A new edit that changes nothing is
 * refused, and the files are left as they were.
 * @param {string[]} args
 * @param {{ parse: Function, crash: Function, die: Function }} host bin/cli.js's helpers
 */
export async function runTraceEdit(args, { parse, crash, die }) {
  const { values: flags, positionals } = parse(args, {
    at: { type: "string" }, within: { type: "string" }, to: { type: "string" }, from: { type: "string" },
    below: { type: "string" }, by: { type: "string" }, color: { type: "string" }, json: { type: "boolean" },
  }, EDIT_USAGE);
  const [target, op, ...rest] = positionals;
  if (!target || !op || rest.length) die(EDIT_USAGE);
  try {
    const no = (what) => { throw new Error(`trace-edit: ${what}`); };
    const made = editFromFlags(op, flags);
    const { base, recipe } = readRecipe(target.endsWith(RECIPE_EXT) ? target : `${target}${RECIPE_EXT}`);
    let undone;
    if (op === "undo") {
      if (!recipe.edits.length) no("nothing to undo");
      undone = recipe.edits.pop();
    } else {
      if (Array.isArray(recipe.colors)) validateEdit(made, recipe.colors);
      recipe.edits.push(made);
    }
    const { result, pixels } = runRecipe(base, normalizeRecipe(recipe));
    const last = result.skipped.find((s) => s.index === recipe.edits.length - 1);
    if (!undone && last) no(`${op} changed nothing: ${last.reason}. The files are as they were.`);
    const files = writeTrace(base, result, { overlayFrom: hasOverlay(base) ? pixels : undefined });
    if (undone) {
      if (!flags.json) console.log(`undone: ${undone.op} ${JSON.stringify({ ...undone, op: undefined })}`);
      printTrace(result, files, flags.json, { undone, skipped: skippedLines(result) });
    } else {
      const { changed, regionsBefore, regionsAfter } = result.lastEdit;
      if (!flags.json) console.log(`changed: ${changed} px; regions: ${regionsBefore} → ${regionsAfter}`);
      printTrace(result, files, flags.json, { changed, regionsBefore, regionsAfter, skipped: skippedLines(result) });
    }
  } catch (e) {
    fail("trace-edit", e, flags.json, crash);
  }
}

/** Earlier edits that did nothing this run, as lines. They stay in the recipe. */
const skippedLines = (result) => result.skipped.map((s) => `edit ${s.index + 1} (${s.edit.op}): ${s.reason}`);

/** Hand a failure to the CLI's crash contract; a person does not need the verb twice. */
export function fail(verb, e, json, crash) {
  const message = typeof e?.message === "string" ? e.message : "";
  const prefix = [`${verb}: `, "trace: "].find((p) => message.startsWith(p));
  if (!json && prefix) e = new Error(message.slice(prefix.length));
  crash(verb, e, Boolean(json));
}
