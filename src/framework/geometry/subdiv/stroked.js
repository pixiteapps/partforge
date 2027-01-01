// The whole stroked body: a cage and its lowered strokes in, one closed triangle mesh out
// (docs/superpowers/specs/2026-12-30-surface-strokes-design.md, "How it is built"). Pure:
// no kernel, no DOM.
//
// The strokes are placed on the `on` cage: its shape says where they lie, how the mesh is
// refined and which way each quad is cut. The built cage then only gives the points, so its
// poses share one placement.
import { h } from "../solid-hash.js";
import { levelFor, subdivPlan, applySubdivPlan, SUBDIV_TOLERANCE, SUBDIV_MAX_TRIANGLES } from "./surface.js";
import { refinePlan, applyRefined } from "./refine.js";
import { meshTolerance, selfIntersections } from "./self-intersect.js";
import { meshSubdiv, throughMessage, signedVolume, FINER_ONLY, PASSES_THROUGH } from "./smooth.js";
import { strokeShapeKey, strokeAmounts } from "./stroke-read.js";
import { layPaths, wantEdgeFor, strokeWeights } from "./stroke-place.js";
import { moveStrokes } from "./stroke-move.js";
import { strokeWidth } from "./stroke-weigh.js";
import { turnDiagonals } from "./stroke-diagonals.js";
import { easeStrokes, movedTriangles } from "./stroke-ease.js";

// How many placements of each tier a memo keeps. A life-size hand's is about 12 MB at preview
// and 70 MB at print, where nothing is dragged: one covers an export built again.
const MOST_PLACEMENTS = { preview: 4, print: 1 };
// The kernel keeps a coordinate as a 32-bit number, and refuses one that is not finite.
const fits = (x) => Number.isFinite(Math.fround(x));

/**
 * A cage snapshot's mesh with its strokes drawn on it. It fails only where meshSubdiv does:
 * a stroke that cannot be drawn is left out, one that would make the surface pass through
 * itself is eased, and a warning names each.
 * @param {object} snapshot  the cage to build
 * @param {"preview" | "print"} tier
 * @param {{ on: object | null, strokes: object[] }} lowered  readStrokes' answer
 * @param {{ memo?: Map, maxTriangles?: number }} [options]  `memo` is the caller's to keep:
 *   it holds each tier's last placements, which a new pose or new amounts use again. `maxTriangles`
 *   overrides the tier's limit, there for tests.
 * @returns {object} what meshSubdiv returns, and `stroked: { refined, weights, ease }`, what
 *   a drag needs to move the mesh again. The arrays in `stroked`, `indices` and `triFace`
 *   are the memo's own: they must not be changed.
 */
export function meshStroked(snapshot, tier, lowered, { memo = new Map(), maxTriangles = SUBDIV_MAX_TRIANGLES[tier] } = {}) {
  const smooth = meshSubdiv(snapshot, tier, { maxTriangles }), sound = !smooth.warnings.some((w) => w.startsWith(PASSES_THROUGH));
  const { plan, refined, weights, skipped, idle } = placementFor(snapshot, tier, smooth.level, lowered, memo, maxTriangles);
  const { strokes } = lowered, { indices } = refined, amounts = strokeAmounts(lowered), scratch = {};
  const mesh = { positions: applyRefined(plan, refined, snapshot.points), indices };
  const move = (ease) => ({ ...moveStrokes(mesh.positions, indices, weights, amounts, ease, scratch), indices });
  let { ease, strokes: eased, own: bodys, moved } = easeStrokes(move, mesh, weights, strokes.map(strokeWidth));
  // Two that cross nothing: a body turned inside out, and one too large for the kernel.
  if (!(signedVolume(moved.positions, indices) > 0) || !moved.positions.every(fits)) {
    ease = new Float32Array(refined.vertexCount);
    eased = strokes.map((_, s) => s);
    moved = move(ease);
  }
  const own = labelsOf(snapshot, lowered.on, smooth, refined.triFace);

  // A stroke turned off by its amount moves nothing either, and that is no fault.
  const missing = [...skipped, ...idle.filter(({ stroke }) => amounts[stroke] !== 0).map(({ stroke, reason }) => ({ name: strokes[stroke].name, reason }))];
  const warnings = [...smooth.warnings, ...missing.map(({ name, reason }) => `subdiv: stroke "${name}" was left out: ${reason}`)];
  if (tier === "print") warnings.push(...coarseWarning(refined, maxTriangles));
  const names = new Set(eased.filter((s) => amounts[s] !== 0).map((s) => strokes[s].name));
  if (names.size > 0) warnings.push(`subdiv: strokes eased where the surface would pass through itself: ${[...names].join(", ")}`);
  // What still crosses is the body's own, not the strokes'. The smooth body has said so, or it
  // shows only in a mesh finer than that one's: the smooth body builds, so this one does too,
  // but not without a word. A preview is checked only where the strokes moved it, and only
  // when easing met such a place.
  if (sound && (tier === "print" || bodys)) {
    const left = bodys ? { indices, triFace: own.triFace } : unmoved(mesh, moved.positions, own.triFace);
    const through = throughMessage(selfIntersections({ positions: moved.positions, ...left }, { eps: meshTolerance(mesh.positions, indices) }), snapshot.ids ?? []);
    if (through) warnings.push(through + FINER_ONLY);
  }
  return { level: plan.level, positions: moved.positions, indices, ...own, warnings, stroked: { refined, weights, ease } };
}

// The strokes placed: { tier, plan, refined, weights, skipped, idle }, from the memo when it has them.
function placementFor(built, tier, builtLevel, lowered, memo, maxTriangles) {
  const on = lowered.on ?? built, { strokes } = lowered;
  const level = lowered.on ? Math.max(builtLevel, levelFor(on, SUBDIV_TOLERANCE[tier], { maxTriangles }).level) : builtLevel;
  const place = lowered.on ? null : h("subdiv-on", on.points, on.faces, on.creases);
  const key = [strokeShapeKey(lowered), tier, level, maxTriangles, place].join("|");
  let placed = memo.get(key);
  memo.delete(key);   // and put back as the last used
  if (!placed) {
    // Room is made first, so the one let go is not held while the new one is made.
    const others = [...memo].filter(([, other]) => other.tier === tier);
    if (others.length >= MOST_PLACEMENTS[tier]) memo.delete(others[0][0]);
    const plan = subdivPlan(on, level), { lines, skipped } = layPaths(applySubdivPlan(plan, on.points), strokes);
    const { quads, ...refined } = refinePlan(plan, on.points, wantEdgeFor(lines, strokes, tier), { maxTriangles });
    const mesh = { positions: applyRefined(plan, refined, on.points), indices: refined.indices };
    const { near, skipped: more, idle, ...weights } = strokeWeights(mesh, lines, strokes);
    refined.indices = turnDiagonals(mesh, quads, near);
    placed = { tier, plan, refined, weights, skipped: [...skipped, ...more], idle };
  }
  memo.set(key, placed);
  return placed;
}

// The triangles the strokes left where they were. Easing has looked at every pair with a moved
// one in it, so where it met nothing of the body's own, only these can still cross each other.
function unmoved({ positions, indices }, moved, triFace) {
  const marks = movedTriangles(indices, positions, moved), of = (t) => !marks[t];
  return { indices: indices.filter((_, i) => of((i / 3) | 0)), triFace: triFace.filter((_, t) => of(t)) };
}

// Each triangle's cage face as the built cage numbers them, and the parts creases make of
// those. `on` may list the same quads in another order, each from another corner.
function labelsOf(built, on, smooth, triFace) {
  if (on) {
    const quad = (f) => { const m = f.indexOf(Math.min(...f)); return [...f.slice(m), ...f.slice(0, m)].join(); };
    const number = new Map(built.faces.map((f, i) => [quad(f), i])), faceOf = on.faces.map((f) => number.get(quad(f)));
    triFace = triFace.map((f) => faceOf[f]);
  }
  const { regions, creasePairs } = smooth;
  if (!smooth.triRegion) return { triFace, triRegion: undefined, regions, creasePairs };
  const partOf = new Uint32Array(built.faces.length);
  smooth.triFace.forEach((f, t) => { partOf[f] = smooth.triRegion[t]; });
  return { triFace, triRegion: triFace.map((f) => partOf[f]), regions, creasePairs };
}

// A mesh coarser than the strokes ask for: by the triangle limit, or, where it is worse, by
// how far one cage face may split.
function coarseWarning({ scale, capped }, maxTriangles) {
  const times = Number(Math.max(scale, capped).toPrecision(2));
  if (!(times > 1)) return [];
  const head = `subdiv: the strokes are drawn with edges ${times} times longer than they need`;
  return [capped > scale ? `${head}, because a cage face splits only so far — split the cage into more faces there, or use wider strokes`
    : `${head}, to stay within ${maxTriangles} triangles — use fewer or wider strokes`];
}
