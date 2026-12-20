// partforge/organic — checks and vocabulary for k.implicit signed-distance bodies.
// The ops themselves stay on the kernel: k.implicit and k.implicitFrames, and for
// subdivision bodies k.cage and k.subdiv (types/kernel.d.ts). `cage` here is k.cage's own
// builder, for code with no kernel (derive).
// Worker-safe: the grammar's leaf modules only — no mesher, no native core, no three.js, no DOM.

import type { ImplicitOptions, ImplicitNode, Cage, CageOptions } from "./kernel.js";

/**
 * The cage builder `k.cage` calls: same options, same Cage. Use it where there is no
 * kernel, such as `derive` reading `centroid(face)` to place a drag handle. Build the
 * solid with `k.cage` and `k.subdiv` as usual.
 */
export declare function cage(options: CageOptions): Cage;

/** A spec the grammar refused: `issues` lists every problem with its path; the message starts "implicit: ". */
export declare class ImplicitSpecError extends Error {
  constructor(issues: string | string[]);
  readonly name: "ImplicitSpecError";
  readonly code: "IMPLICIT_SPEC";
  readonly issues: string[];
}

/** A spec too large to mesh at its resolution; the message starts "implicit: ". */
export declare class ImplicitSizeError extends Error {
  constructor(message: string);
  readonly name: "ImplicitSizeError";
  readonly code: "IMPLICIT_SIZE";
}

/**
 * Check a k.implicit spec without a kernel. Throws one ImplicitSpecError listing every
 * issue; returns nothing when the spec is valid. `imageNames` lists the part's declared
 * images, so a texture detail naming an undeclared image is refused.
 */
export declare function validateImplicit(spec: ImplicitOptions, options?: { imageNames?: ReadonlySet<string> | null }): void;

/** Every node `kind` the grammar accepts in a spec's tree. */
export declare const IMPLICIT_NODE_KINDS: readonly string[];
/** Every `kind` the grammar accepts in a spec's `detail` list. */
export declare const IMPLICIT_DETAIL_KINDS: readonly string[];

// --- goo helpers: plain functions returning plain-data k.implicit nodes -------

type GooPoint = [number, number, number];

/** A seeded generator of numbers in [0, 1): xorshift32 on `Math.round(seed) >>> 0 || 1`. */
export declare function gooRandom(seed: number): () => number;

/**
 * A `tube` from `a` to `b` on a quadratic curve that sags down by `sag · |b − a|` at its
 * control point; its radius flares to `ends` (one number or `[atA, atB]`, default 3.8)
 * and necks to `waist` (default 1.6). `steps` (default 6) segments.
 */
export declare function gooStrand(a: GooPoint, b: GooPoint, options?: { ends?: number | [number, number]; waist?: number; sag?: number; steps?: number }): ImplicitNode;

/**
 * A `triangle` sheet of half thickness `r` (default 1.2); with `0 < hole ≤ 1`, a
 * `subtract` of a capsule on the incentre, radius `hole · 0.55 ·` the inradius, which
 * stays inside the outline for every triangle.
 */
export declare function gooSheet(a: GooPoint, b: GooPoint, c: GooPoint, options?: { r?: number; hole?: number }): ImplicitNode;

/** A tapered `capsule` hanging `length` from 2 mm above `at`, and a `sphere` bulb at its foot, never below z = max(`bulb`, `tip`). */
export declare function gooDrip(at: GooPoint, options?: { length?: number; r?: number; tip?: number; bulb?: number }): [ImplicitNode, ImplicitNode];

/** `melt` in one damped union of width `k` (default 6); `crisp` joined to it with width `fillet` (default 2), not damped. */
export declare function goo(options: { melt: ImplicitNode[]; crisp?: ImplicitNode[]; k?: number; fillet?: number }): ImplicitNode;

/**
 * `point` moved onto the surface `offset` mm outside the one `distance` describes (from
 * `implicitDistance`, partforge/geometry), and the unit normal there.
 */
export declare function onSurface(distance: (x: number, y: number, z: number) => number, point: GooPoint, offset?: number): { point: GooPoint; normal: GooPoint };

/**
 * A puddle on the ground: per point a flat rounded `cylinder` lobe (footprint radius
 * (11…17) · `spread`, `height` tall above z = 0), one or two flat `capsule` fingers
 * pointing away from the centroid and one flat `capsule` runner to it, plus a central
 * lobe of a foot lobe's size on the centroid: lobes joined by necks, one piece. Point
 * heights are ignored. The ground cut is required: half of every node is below z = 0,
 * so use it only under an `intersect` with a `halfspace` at z = 0.
 */
export declare function gooPuddle(points: GooPoint[], options?: { spread?: number; height?: number; seed?: number }): ImplicitNode[];

/**
 * Goo on `target`'s surface near `points`: the target grown by `thickness` (default 10),
 * kept only inside a `sphere` at each point and 2–3 `tube` tongues that creep uphill along
 * the surface (turned aside by up to 0.3 rad, starting at least 2 mm inside their sphere),
 * `creep` mm (default 20) at most. `distance` is `implicitDistance(target)`.
 * `target` must not use a `frame`. The result shares the caller's `target` object, not a copy.
 */
export declare function gooSkin(
  target: ImplicitNode,
  distance: (x: number, y: number, z: number) => number,
  points: GooPoint[],
  options?: { thickness?: number; creep?: number; seed?: number },
): ImplicitNode;

/**
 * The branching web from `top` anchors down to `bottom` points on the ground: pairs of
 * nearest top anchors meet at a junction part-way down, legs run on to the ground, and
 * `gooSheet`s fill some of the triangles. A top anchor in no pair gets one direct strand.
 * Every strand starts at its higher end; `junctions` are in pair order.
 */
export declare function gooWeb(top: GooPoint[], bottom: GooPoint[], options?: {
  seed?: number; density?: number; membranes?: number; ends?: number; waist?: number; sag?: number; sheet?: number;
}): { strands: ImplicitNode[]; sheets: ImplicitNode[]; junctions: GooPoint[] };
