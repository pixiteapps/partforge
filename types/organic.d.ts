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
// Every goo helper refuses (throws) an input number outside one range, so no finite input
// makes an infinite or NaN node: every coordinate, and every other signed number (`sag`,
// `turn`, `twist`, `offset`), within ±1e6; every length, radius or other positive size
// (`ends`, `waist`, `r`, `spread`, …) from 1e-6 to 1e6 mm; a size that may be 0 (`k`,
// `fillet`, `minR`) at most 1e6. Seeds and the 0-to-1 fractions keep their own ranges.

type GooPoint = [number, number, number];

/** A seeded generator of numbers in [0, 1): xorshift32 on `Math.round(seed) >>> 0 || 1`. */
export declare function gooRandom(seed: number): () => number;

/**
 * A `tube` from `a` to `b` on a quadratic curve that sags down by `sag · |b − a|` at its
 * control point, `steps` (default 24) segments. Its radius is a catenoid, the shape of a
 * liquid film: `waist · cosh((t − t0) / λ)` along the tube, flaring to `ends` (one number
 * or `[atA, atB]`, default 8) and necked to `waist` (default 3). The neck t0 is `neck`
 * (0.1 to 0.9, default 0.38) of the length from the higher end. When the ends are level
 * within 0.5 mm the neck is half way, or `neck` of the length from `a` if `neck` is passed. On a
 * strand shorter than 70 mm the end radii are scaled by length / 70, never under `waist`;
 * an end no wider than `waist` keeps that side at `waist`.
 */
export declare function gooStrand(a: GooPoint, b: GooPoint, options?: { ends?: number | [number, number]; waist?: number; sag?: number; steps?: number; neck?: number }): ImplicitNode;

/**
 * A `triangle` sheet of half thickness `r` (default 1.2); with `0 < hole ≤ 1`, a
 * `subtract` of a capsule on the incentre, radius `hole · 0.55 ·` the inradius, which
 * stays inside the outline for every triangle. A hole whose rounded radius (0.01 mm) is
 * no wider than the rounded `r` is refused.
 */
export declare function gooSheet(a: GooPoint, b: GooPoint, c: GooPoint, options?: { r?: number; hole?: number }): ImplicitNode;

/** A tapered `capsule` hanging `length` from 2 mm above `at`, and a `sphere` bulb at its foot, its foot never below the larger of `bulb` and `tip` as emitted (rounded to 0.01 mm), so nothing goes below z = 0. */
export declare function gooDrip(at: GooPoint, options?: { length?: number; r?: number; tip?: number; bulb?: number }): [ImplicitNode, ImplicitNode];

/**
 * A strand that is not round: `tube` (as gooStrand or gooWeb return it) redrawn as two or
 * three thinner tubes side by side along the same centre line and radius law, in one damped
 * union. `shape` (default "oval"): "oval", "ribbon", "ridged" or "lobed". `flat`
 * (0 to 1, default 1) is how far the section moves from round: lobe offsets × `flat`, lobe
 * radius factor `1 + (s − 1) · flat`; at 0 the input tube itself is returned. The wide
 * direction is `across` (default chord × +z, [1, 0, 0] for a vertical chord) made
 * perpendicular to the tangent, turned about it by `turn + twist · (t − 0.5)` radians, t
 * the index fraction; where `across` is parallel to the tangent the world axis least
 * aligned with it stands in; since `across` is projected at each point, the wide direction
 * can swing round where the tube turns to run along it, so pass an `across` the tube never
 * runs along. `endFlat` (0 to 1, default 1: no easing, full width to both
 * ends): below 1 the offsets are `endFlat` of their size at each end, eased to full from
 * 30% to 70% of the length, for a strand that ends in a ball. `minR` (mm, default 0):
 * `flat` is lowered for this tube until no lobe is thinner, to 0 when the tube is; it
 * holds on the emitted (rounded) radii. The
 * union's k is the shape's width for a tube whose smallest radius is 3 mm, × smallest
 * radius / 3 × `flat`. The tube must carry only `kind`, `points`, `r` and optionally
 * `smooth`, carried onto every lobe (one with `at`, `frame` or `label` is refused).
 */
export declare function gooSection(tube: ImplicitNode, options?: {
  shape?: "oval" | "ribbon" | "ridged" | "lobed"; flat?: number; turn?: number; twist?: number;
  across?: GooPoint; minR?: number; endFlat?: number;
}): ImplicitNode;

/** `melt` in one damped union of width `k` (default 6); `crisp` joined to it in a second damped union of width `fillet` (default 2). */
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
 * heights are ignored. A ground cut is required (an intersect with a halfspace at z = 0,
 * or a mesh cut below z = 0): every lobe is centred on z = 0, half of it below; fingers
 * and runners are sunk deeper, their tops at 0.85, 0.75 and 0.7 of `height`.
 */
export declare function gooPuddle(points: GooPoint[], options?: { spread?: number; height?: number; seed?: number }): ImplicitNode[];

/**
 * The branching web from `top` anchors down to `bottom` points on the ground: pairs of
 * nearest top anchors meet at a junction part-way down, and each runs on through it to the
 * ground as one tube (with `curl` above 0, tangent to the other there). Each such tube
 * takes gooStrand's taper along its whole length, anchor to foot, so it neither swells nor
 * pinches at the junction. With only one bottom point, the second anchor's strand stops
 * at the junction, ending (and necking) at the smaller of its own waist and the
 * through-tube's radius there. `gooSheet`s fill some of the triangles. A top anchor in no
 * pair gets one direct strand; only direct strands take `sag`.
 * Each end radius is its own random draw from `ends`, a foot's then × 1.1; the draws are
 * separate, so a foot can be narrower than its top. On a strand shorter than 70 mm the
 * end radii shrink in proportion to its length (× length / 70), never below its waist.
 * `curl` (0 to 0.6, default 0.35) is the most strands bend into a fork: 0 runs each
 * strand straight to the junction and on to its foot, meeting the other in a sharp V;
 * 0.6 sweeps both into one shared direction well above and below the junction, a long
 * smooth fork. Where a fork sits low or a foot is far out, the bend is reduced so the
 * strand never dips under the ground or rises over its anchor. `neck` (0.1 to 0.9) is
 * gooStrand's `neck`, passed to every strand.
 * `branches` (a whole number, default 0) is the most branches to make: thin round tubes
 * that peel off one strand, tangent to it, and merge into a neighbour lower down, tangent
 * to that one: a 15-point cubic, control points 0.42 of the chord along each strand,
 * necking half way to `waist` × (0.6 to 0.9) and widening to 0.85 of each strand's radius.
 * Candidates are tried in a shuffled order; one is kept only if all of these hold, checked
 * in this order:
 *  1. It starts at a point of one strand (A) that is not A's first point nor one of its
 *     last three.
 *  2. The nearest point of the other strand (B) is 9 to 28 mm from the start (the gap).
 *  3. It lands 1.6 × (0.8 to 1.4) × the gap further along B, measured by length from that
 *     nearest point, and never at B's last point; where B ends before 0.7 × that run, there
 *     is no branch.
 *  4. The landing is at least 4 mm lower than the start.
 *  5. It never lands on a point A also passes through (a fork's junction, shared by both
 *     strands).
 *  6. Two strands share at most two branches.
 *  7. Its chord (start to landing) is at most 45 mm.
 *  8. Its drop (start z − landing z) is at least 0.35 × the chord (about 20°).
 *  9. Where A or B has no direction at the branch's end (two equal neighbouring points),
 *     there is no branch.
 *  10. Every segment of its curve falls at least 0.28 × its length (about 16°), so no part
 *      of it is level.
 *  11. Its middle point is at z ≥ 6.
 *  12. Its middle point is at least 16 mm from every branch already kept.
 *  13. Every point of it is at least 5 mm from the centre line of each strand other than A
 *      and B, and outside that strand (farther from its centre line than its radius).
 *  14. With `droop` above 0, after rules 1 to 13 pass: one branch in five (drawn) hangs
 *      straight, and so does a branch whose chord is vertical. Every other branch sags:
 *      each point moves by d · sin²(π t) (t from 0 at its start to 1 at its landing) along
 *      the direction square to the chord in the vertical plane through it, pointing down,
 *      so the sag is a belly hanging below the chord. d = `droop` × chord × a draw from 0.6
 *      to 1. The bump and its slope are zero at both ends, so the branch still leaves and
 *      joins its strands tangent; it may run level or slightly uphill near an end. Rules 1
 *      to 13 judge the path before the sag (rule 12 its unsagged middle); the films follow
 *      the sagged path.
 *  15. No point the sag lowers is below z = 6 (rule 11's floor).
 *  16. No sagged point is within 5 mm of a third strand's centre line or inside it (rule
 *      13, on the sagged points).
 *  17. No point of the belly (the middle 60% of the branch) is closer to A's or B's surface
 *      than the branch's radius there + 1 mm, which would melt the belly back into its host
 *      and hide it. A belly point the unsagged branch already holds that close (its neck,
 *      beside a fat host) is not judged. Such a point may sink deeper into its host's
 *      blend: by up to about 7 mm at `droop` 0.25 and 8.5 mm at 0.5, measured over seeds 1
 *      to 40 of the slime stand.
 *  18. A sag that breaks rule 15, 16 or 17 is halved and tried again, up to 3 times; if it
 *      still breaks one, the branch hangs straight. A sag never removes a branch. With
 *      `droop` 0 nothing is drawn and the output is exactly as without it.
 * The first `branches` that pass are kept, so a web may get fewer than asked. Each acute
 * crotch gets a `gooSheet` film of half thickness `sheet`. Branches draw from their own generator: with `branches` 0 every other field is
 * as before, and asking for some moves no strand, sheet or junction.
 * Defaults: `ends` 8, `waist` 3. Every strand starts at its higher end;
 * `junctions` are in pair order; `branches` is one `{ tube, sheets }` per branch (0 to 2
 * films), so a caller can drop a whole branch.
 */
export declare function gooWeb(top: GooPoint[], bottom: GooPoint[], options?: {
  seed?: number; density?: number; membranes?: number; ends?: number; waist?: number;
  sag?: number; sheet?: number; neck?: number; curl?: number; branches?: number; droop?: number;
}): { strands: ImplicitNode[]; sheets: ImplicitNode[]; junctions: GooPoint[]; branches: { tube: ImplicitNode; sheets: ImplicitNode[] }[] };
