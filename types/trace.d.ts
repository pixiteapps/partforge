// partforge/trace — an image to colour regions that tile, as a
// `partforge-vector` document (docs/VECTOR-FORMAT.md) that `k.vector2d` reads.
//
// Pure JS: no DOM, no Node. A host gives it RGBA pixels and a recipe; decoding
// the image and reading or writing files is the host's. Never re-exported from
// the main entry or from `partforge/geometry`: a build reads the traced file,
// it does not trace.

import type { VectorDocument } from "./ingest.js";

/** An image: 4 bytes a pixel, RGBA, rows top to bottom. */
export interface TracePixels {
  width: number;
  height: number;
  data: Uint8Array | Uint8ClampedArray;
}

/** One colour of the palette. `name` becomes the shape's name in the document. */
export interface TraceColor {
  name: string;
  /** `#rrggbb`. */
  hex: string;
}

/** A place in the image as fractions: `[0, 0]` is the top left, `[1, 1]` the bottom right. */
export type TraceFrac = [number, number];

/** What is traced: the whole image, what lies inside a rough outline, or a mask image's white pixels. */
export type TraceSubject =
  | "all"
  | { outline: TraceFrac[]; /** Remove the background the outline lets in. Default true. */ refine?: boolean }
  | { /** A PNG of the image's size, as a path relative to the recipe. */ mask: string };

/** One change to a trace. A place is `at` (the region under one point) or `within` (the pixels inside an outline). */
export type TraceEdit =
  | { op: "recolor"; at?: TraceFrac; within?: TraceFrac[]; to: string }
  | { op: "erase"; at?: TraceFrac; within?: TraceFrac[] }
  | { op: "fill"; at?: TraceFrac; within?: TraceFrac[]; to: string }
  | { op: "despeckle"; belowMm: number; color?: string }
  | { op: "smooth"; byMm: number; within?: TraceFrac[] }
  | { op: "merge"; from: string; to: string };

/** A recipe as written by hand or by the CLI; `normalizeRecipe` fills what is left out. */
export interface TraceRecipeInput {
  format?: "partforge-trace";
  version?: 1;
  /** The image, as a path relative to the recipe. */
  source: string;
  /** `sha256:<hex>` of the image file. */
  sourceHash?: string;
  /** `sha256:<hex>` of the mask file, when the subject is `{ mask }`. */
  maskHash?: string;
  /** 2 to 8 named colours, or `{ auto: N }` to have N chosen from the subject. */
  colors: TraceColor[] | { auto: number };
  /** Default `"all"`. */
  subject?: TraceSubject;
  /** The width of the whole image in the document, in mm. Default 100. */
  widthMm?: number;
  /** Nothing narrower than this is kept. Default 1% of `widthMm`. */
  minFeatureMm?: number;
  /** How far an outline may be moved to simplify it. Default half of `minFeatureMm`. */
  smoothMm?: number;
  edits?: TraceEdit[];
}

/** A complete recipe: every input of a trace, and its edits. The source of truth for a trace. */
export interface TraceRecipe {
  format: "partforge-trace";
  version: 1;
  source: string;
  sourceHash: string;
  /** Present only when the subject is `{ mask }`. */
  maskHash?: string;
  colors: TraceColor[] | { auto: number };
  subject: "all" | { outline: TraceFrac[]; refine: boolean } | { mask: string };
  widthMm: number;
  minFeatureMm: number;
  smoothMm: number;
  edits: TraceEdit[];
}

/** One connected area of one colour. An `id` holds for one run only; edits take places. */
export interface TraceRegion {
  id: number;
  color: string;
  areaMm2: number;
  /** The width of the widest disc that fits in it. */
  widthMm: number;
  /** A point well inside it. */
  at: TraceFrac;
}

/** The colour map: one colour index a pixel, or `NONE` where there is no subject. */
export interface TraceLabelMap {
  width: number;
  height: number;
  labels: Uint8Array;
}

export interface TraceResult {
  /** One shape per colour (those with regions), and `silhouette`: every colour as one. */
  document: VectorDocument;
  /** The recipe as used; `{ auto: N }` is replaced by the colours chosen. */
  recipe: TraceRecipe & { colors: TraceColor[] };
  /** The outlines filled in flat colour, at the traced size. */
  preview: { width: number; height: number; data: Uint8Array };
  /** Largest first. */
  regions: TraceRegion[];
  palette: { name: string; hex: string; /** Share of the subject, 0 to 1. */ share: number; regions: number }[];
  totals: { outlines: number; points: number; /** Boundaries kept as they were because simplifying them made a crossing. */ unsimplified: number };
  warnings: string[];
  /** Edits that changed nothing on this run. They stay in the recipe. */
  skipped: { index: number; edit: TraceEdit; reason: string }[];
  /** What the recipe's last edit changed; null with no edits, or when it was skipped. */
  lastEdit: { index: number; changed: number; regionsBefore: number; regionsAfter: number } | null;
  labelMap: TraceLabelMap;
  mmPerPx: number;
}

/** The label of a pixel that is not subject. */
export declare const NONE: 255;

/** The recipe version this build writes and reads. */
export declare const RECIPE_VERSION: 1;

/**
 * Trace an image. A pure function of the pixels and the recipe: the same input
 * gives the same document. Throws `trace: …` on an input it cannot use.
 * `maskPixels` is the mask image, when the recipe's subject is `{ mask }`.
 */
export declare function traceImage(pixels: TracePixels, recipe: TraceRecipeInput, extra?: { maskPixels?: TracePixels }): TraceResult;

/** Fill a recipe's defaults and check every field. Returns a new recipe. Throws `trace: …`. */
export declare function normalizeRecipe(input: TraceRecipeInput): TraceRecipe;

/** Parse the CLI's `--colors`: `name=#rrggbb,name=#rrggbb,…` or `auto:N`. Throws `trace: --colors …`. */
export declare function parseColors(text: string): { colors: TraceColor[]; auto?: undefined } | { auto: number; colors?: undefined };

/**
 * Check an edit's shape, and its colour names when `colors` is given.
 * Throws `trace: edit <op>: …`, or `trace: edit <n> (<op>): …` with `index`.
 */
export declare function validateEdit(edit: TraceEdit, colors?: { name: string }[] | null, index?: number): void;

/**
 * Apply one edit to a colour map; the map given is not changed. `changed` is
 * the pixel count: 0 means the edit did nothing, and `reason` says why.
 * `alpha` is 1 where the source image is opaque: `fill` sets no other pixel.
 */
export declare function applyEdit(
  map: TraceLabelMap,
  edit: TraceEdit,
  ctx: { colors: { name: string }[]; mmPerPx: number; alpha: { width: number; height: number; bits: Uint8Array } },
): { map: TraceLabelMap; changed: number; reason?: string };
