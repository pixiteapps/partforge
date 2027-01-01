// Re-posing a subdivision-cage body's last exact mesh from moved cage points, with no
// kernel (docs/superpowers/specs/2026-11-22-cage-pose-drag-design.md, and 2026-12-27-multi-
// cage-drag-design.md for a body made of several cages). The skin controller (skin-drag.js)
// holds one CAGE BASE per sub-part: for each cage, the subdiv plan built from its snapshot at
// the base delivery at the ties' level, and the delivery's ties. A deform applies each plan to
// its live cage's points (the smooth surface at the new pose, one triangle order for the whole
// drag), then places every delivered vertex from its tie on its own cage
// (subdiv/ties.js's rule: x = w0·A + w1·B + (1 − w0 − w1)·C on its limit triangle).
//
// The probe lists a body's snapshots in call order and the ties list its cages in Manifold's
// run order, which a label() can change, so makeCageBase MATCHES them and each cage of a base
// remembers its place in the probe's list (`source`). Everything after that takes the live
// probe entry's whole `cages` list.
//
// Normals: vertex normals of the moved limit mesh, interpolated with the same weights and
// normalised. A vertex normal is the sum of its triangles' UNIT normals, the rule the exact
// build shades with (creased-normals.js: every incident triangle gets one vote), so at the
// base's own pose the deformed normals are the delivered ones (within 0.03° on the cage
// hand). Area weighting was measured too: 2.25° off at rest at the hand's extraordinary
// points, because the exact build does not weight by area. A cut face's vertices take the
// skin's normal there too (the cut is not redone during a drag; the mesh is display only).
//
// A cage with surface strokes (docs/superpowers/specs/2026-12-30-surface-strokes-design.md,
// "Dragging") is drawn on its refined mesh, from what the kernel sent with the ties: the
// refinement, each stroke's weights, and the easing of the base's own build. Nothing is placed
// or refined here. The live cage gives the points and the strokes' amounts; the base's easing
// stands until the exact build. The plan is the `on` cage's, as the kernel's was.
//
// A live cage whose topology or stroke shape is not the base's (an extrude a slider added, a
// face count or a stroke's width changed) is refused, whichever cage of the body it is:
// deformCage writes nothing and answers false, and the controller falls back to the exact build.
//
// Pure: no DOM, no kernel, worker-safe.
import { subdivPlan, applySubdivPlan, sameTopology } from "../geometry/subdiv/surface.js";
import { applyRefined } from "../geometry/subdiv/refine.js";
import { moveStrokes, vertexNormals } from "../geometry/subdiv/stroke-move.js";
import { cageKey, sameStrokeShape, strokeAmounts } from "../geometry/subdiv/stroke-read.js";
import { MAX_TIED_CAGES, TIE_WEIGHTS, tiesHold, tiesHoldFor } from "../geometry/subdiv/ties.js";
import { DRAG_CHECK_LEVEL, dragValidity } from "../geometry/subdiv/smooth.js";

/**
 * The cage-base entry rule (a build-probe entry): trusted, cagePosable, one cage to
 * MAX_TIED_CAGES, a defined shapeHash. The ONE spelling: the editor's skin controller
 * (skin-drag.js) asks it, and the preview through oneCagePosableEntry.
 */
export const cagePosableEntry = (e) => !!(e && e.trusted && e.cagePosable && Array.isArray(e.cages)
  && e.cages.length >= 1 && e.cages.length <= MAX_TIED_CAGES && e.shapeHash !== undefined);

/**
 * The same rule for a cached preview (preview-cage.js, preview-pose.js), whose file stores
 * the ties of a one-cage body only.
 */
export const oneCagePosableEntry = (e) => cagePosableEntry(e) && e.cages.length === 1;

const sameFaces = (a, b) => {
  if (a === b) return true;
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const f = a[i], g = b[i];
    if (f.length !== g.length) return false;
    for (let j = 0; j < f.length; j++) if (f[j] !== g[j]) return false;
  }
  return true;
};

// Is `live` this base cage's topology and stroke shape? Exact, never a hash. The common case
// (the same faces listed in the same order, no creases) is answered without re-canonicalising
// the base; anything else goes to sameTopology.
function sameCage(snapshot, pointCount, live) {
  if (!live || !Array.isArray(live.points) || live.points.length !== pointCount) return false;
  if (!sameStrokeShape(snapshot.strokes, live.strokes)) return false;
  const noCreases = !(snapshot.creases?.length) && !(live.creases?.length);
  if (noCreases && sameFaces(snapshot.faces, live.faces)) return true;
  return sameTopology(snapshot, live);
}

// Is a live probe entry's `cages` list the base's, cage for cage?
const sameCages = (base, live) => Array.isArray(live) && live.length === base.cages.length
  && base.cages.every((c, j) => sameCage(c.snapshot, base.pointCounts[j], live[c.source]));

// The ties' cages: the list, or the one cage whose key and level sit at the top.
const tiedCages = (ties) => ties.cages ?? [{ key: ties.key, level: ties.level }];

// Is a tied cage's `stroked` what a base of a cage with these lowered strokes (undefined for
// none) needs? Whether the refinement is of its plan is tiesAgree's to prove.
function strokesFit(stroked, strokes) {
  if (!stroked || !strokes) return !stroked && !strokes;
  const { refined, weights, ease } = stroked;
  return !!refined?.locals && refined.indices instanceof Uint32Array && weights?.count === strokes.strokes.length
    && (ease === null || (ease instanceof Float32Array && ease.length === refined.vertexCount));
}

/**
 * Whether `ties` were made against these snapshots' topologies and stroke shapes: well-formed,
 * and the same keys (cageKey), as many of each, in any order. Cheap (no plan): the skin controller asks it
 * when a delivery arrives and builds the plans only when a drag needs them.
 *
 * As many of each: two cages alike in every point are ONE solid to the backend, so the ties
 * then name fewer cages than the probe lists, and a slider that moves one of the two apart
 * has nothing on screen to move.
 * @param {object[]} snapshots  a build-probe entry's `cages`
 */
export function tiesFitCages(snapshots, ties) {
  if (!Array.isArray(snapshots) || !ties || !(ties.tri instanceof Uint32Array) || !(ties.w instanceof Float32Array)) return false;
  if (ties.w.length !== TIE_WEIGHTS * ties.tri.length) return false;
  if (ties.cages && !(ties.cage instanceof Uint8Array && ties.cage.length === ties.tri.length)) return false;
  const tied = tiedCages(ties);
  if (tied.length !== snapshots.length || !snapshots.every(Boolean)) return false;
  const left = snapshots.map((s) => ({ key: cageKey(s), strokes: s.strokes }));
  return tied.every(({ key, stroked }) => {
    const i = left.findIndex((s) => s.key === key);
    return i >= 0 && strokesFit(stroked, left.splice(i, 1)[0].strokes);
  });
}

// Each cage's delivered vertices, or null when a vertex names a cage past the list. One
// cage has every vertex and needs no list (`vertices` null).
function verticesByCage(ties, count) {
  if (count === 1) return ties.cage?.some((j) => j > 0) ? null : [null];
  const sizes = new Array(count).fill(0);
  for (let v = 0; v < ties.cage.length; v++) {
    if (ties.cage[v] >= count) return null;
    sizes[ties.cage[v]]++;
  }
  const lists = sizes.map((size) => new Uint32Array(size));
  sizes.fill(0);
  for (let v = 0; v < ties.cage.length; v++) { const j = ties.cage[v]; lists[j][sizes[j]++] = v; }
  return lists;
}

// What draws a cage snapshot at the ties' level: its plan, and what the ties sent of its
// strokes (undefined for a smooth cage).
function makeSurface(snapshot, level, stroked) {
  if (!stroked) return { plan: subdivPlan(snapshot, level) };
  return {
    plan: subdivPlan(snapshot.strokes.on ?? snapshot, level), stroked,
    // The drag check looks at the smooth body, and so on the built cage's own diagonals.
    check: subdivPlan(snapshot, Math.min(level, DRAG_CHECK_LEVEL)),
    scratch: { refine: {}, move: {} },
  };
}
const trianglesOf = ({ plan, stroked }) => (stroked ? stroked.refined : plan).indices;

// The surface's mesh at a snapshot's points and stroke amounts: { positions, indices,
// normals? }. The strokes' move has the finished mesh's normals; a smooth one's are not made.
function meshAt({ plan, stroked, scratch }, { points, strokes }) {
  if (!stroked) return { positions: applySubdivPlan(plan, points).positions, indices: plan.indices };
  const { refined, weights, ease } = stroked, { indices } = refined;
  const smooth = applyRefined(plan, refined, points, scratch.refine);
  return { ...moveStrokes(smooth, indices, weights, strokeAmounts(strokes), ease, scratch.move), indices };
}

// Do the vertices `list`, tied to a cage of this rest mesh, lie where it puts them
// (subdiv/ties.js's tiesHold)?
function holdsOn(rest, ties, list, positions) {
  const own = { tri: new Uint32Array(list.length), w: new Float32Array(TIE_WEIGHTS * list.length) };
  const at = new Float32Array(3 * list.length);
  list.forEach((v, i) => {
    own.tri[i] = ties.tri[v];
    own.w[2 * i] = ties.w[2 * v]; own.w[2 * i + 1] = ties.w[2 * v + 1];
    at[3 * i] = positions[3 * v]; at[3 * i + 1] = positions[3 * v + 1]; at[3 * i + 2] = positions[3 * v + 2];
  });
  return tiesHold(own, at, rest.positions, rest.indices);
}

/**
 * A cage base for a delivery's ties, or null when the ties were not made against these
 * snapshots' topologies and stroke shapes, or do not fit their plans, or cannot be matched to them.
 *
 * Matching: a cage of the ties takes the snapshot with its key (cageKey). Where several cages
 * share a key (two rows of teeth), it takes the one unused snapshot whose rest surface its
 * vertices lie on; vertices that lie on two of them could be moved by the wrong one, so that
 * makes no base. A cage with no vertices (buried in another, or cut away whole) is matched
 * last, to any snapshot of its key that is left: none of it is drawn, but its topology and
 * its pose are still checked. That a cage matched by key alone agrees with its snapshot is
 * tiesAgree's to prove.
 *
 * @param {{ points: number[][], faces: number[][], creases?: number[][] }[]} snapshots  the
 *   build-probe entry's `cages` at the base delivery's own params (each plan's triangle order
 *   is its ties')
 * @param {object} ties  one cage's { key, level, tri, w }, or { cages, cage, tri, w } for several
 *   cages or a stroked one
 * @param {Float32Array} positions  the delivered positions, read only to tell cages with one
 *   key apart
 * @returns {{ cages: { snapshot: object, plan: object, limitNormals?: Float64Array, stroked?: object,
 *   check?: object, source: number, vertices: Uint32Array | null }[], ties: object, pointCounts: number[] } | null} `cages` by the
 *   ties' cage index; `source` is the cage's index in `snapshots`; `vertices` null means all;
 *   `limitNormals` is a smooth cage's, `stroked` and `check` (the smooth body's plan at the
 *   drag check's level) a stroked one's
 */
export function makeCageBase(snapshots, ties, positions) {
  if (!tiesFitCages(snapshots, ties)) return null;
  const tied = tiedCages(ties);
  const lists = verticesByCage(ties, tied.length);
  if (!lists) return null;
  const keys = snapshots.map(cageKey);
  const unused = new Set(keys.keys());
  // By snapshot, then by what of a tied cage its surface depends on: its strokes' data, or
  // for a smooth cage the level.
  const surfaces = snapshots.map(() => new Map());
  const surfaceOf = (i, { level, stroked }) => {
    const id = stroked ?? level;
    if (!surfaces[i].has(id)) surfaces[i].set(id, { ...makeSurface(snapshots[i], level, stroked), rest: null });
    return surfaces[i].get(id);
  };
  const lieOn = (i, j) => {
    const surface = surfaceOf(i, tied[j]);
    if (lists[j].some((v) => ties.tri[v] >= trianglesOf(surface).length / 3)) return false;
    surface.rest ??= meshAt(surface, snapshots[i]);
    return holdsOn(surface.rest, ties, lists[j], positions);
  };
  const empty = (j) => lists[j]?.length === 0;
  const cages = new Array(tied.length);
  try {
    for (const j of [...tied.keys()].sort((a, b) => empty(a) - empty(b))) {
      const { key } = tied[j];
      let fits = [...unused].filter((i) => keys[i] === key);
      if (!empty(j) && keys.indexOf(key) !== keys.lastIndexOf(key)) {
        if (positions?.length !== 3 * ties.tri.length) return null;
        fits = fits.filter((i) => lieOn(i, j));
        if (fits.length !== 1) return null;
      }
      if (!fits.length) return null;
      const [source] = fits;
      unused.delete(source);
      const { rest: _, ...surface } = surfaceOf(source, tied[j]);
      cages[j] = { snapshot: snapshots[source], ...surface, source, vertices: lists[j] };
      // Scratch for a smooth cage's vertex normals, reused by every deform.
      if (!surface.stroked) cages[j].limitNormals = new Float64Array(3 * limitCount(surface.plan));
    }
  } catch { return null; }
  for (let v = 0; v < ties.tri.length; v++) {
    if (ties.tri[v] >= trianglesOf(cages[ties.cages ? ties.cage[v] : 0]).length / 3) return null;
  }
  return { cages, ties, pointCounts: cages.map((c) => c.snapshot.points.length) };
}

// How many limit vertices a plan's triangles name.
function limitCount({ indices }) {
  let n = 0;
  for (let i = 0; i < indices.length; i++) if (indices[i] >= n) n = indices[i] + 1;
  return n;
}

/**
 * Whether the base's plans and its ties agree: every delivered vertex placed from its tie on
 * its cage's REST surface (the base snapshot's own points and strokes) lands within TIE_TOLERANCE of
 * where it was delivered (subdiv/ties.js's tiesHold, the rule the worker sent them by). The
 * topology key ignores face order and is a hash, so a plan whose triangles come in another
 * order than the worker's (a cage listing its faces differently at the same params, a
 * collision) passes the key and fails here. Run once per base, before its first deform.
 * @param {Float32Array} positions  the delivered positions, before anything wrote into them
 * @param {{ tolerance?: number, quantized?: boolean }} [opts]  tiesHold's options, for ties
 *   read from a preview file (preview-cage.js); omitted, the worker's own rule
 */
export function tiesAgree(base, positions, opts) {
  if (!base || positions.length !== 3 * base.ties.tri.length) return false;
  let rest;
  try { rest = base.cages.map((c) => meshAt(c, c.snapshot)); } catch { return false; }
  return base.ties.cages ? tiesHoldFor(base.ties, positions, rest, opts)
    : tiesHold(base.ties, positions, rest[0].positions, rest[0].indices, opts);
}

/**
 * Whether the base may draw the pose of `snapshots`, a live probe entry's `cages` (the drag
 * validity check, subdiv/smooth.js's dragValidity, on each cage's smooth surface: strokes
 * change no verdict). Undefined when they
 * are not the base's topologies (deformCage refuses them, and the exact build takes over);
 * null for a valid pose; else `{ message }`, meshSubdiv's own wording, of the first cage that
 * fails. Each cage is checked against itself only: two cages of one body are meant to overlap.
 *
 * `excuseRest` leaves out a cage whose BASE pose already fails the check: refusing its next
 * pose would only send a slider back to a pose as bad, whichever cage the slider moves, and
 * leave no way out of it. The exact build then decides.
 */
export function cagePoseValidity(base, snapshots, { excuseRest = false } = {}) {
  if (!base || !sameCages(base, snapshots)) return undefined;
  for (const c of base.cages) {
    if (excuseRest && restFails.get(c.snapshot)) continue;
    // The plan's triangles name the BASE snapshot's faces (a pose may list them in another order).
    const bad = dragValidity(c.check ?? c.plan, snapshots[c.source].points, { ids: c.snapshot.ids ?? [] });
    if (bad && !(excuseRest && cageRestFails(c))) return bad;
  }
  return null;
}

// Whether a cage's base pose fails the drag check itself: asked once per base snapshot, and
// only when something needs to know (a refused pose), so a sound body never pays for it.
const restFails = new WeakMap();   // base snapshot -> boolean
function cageRestFails({ snapshot, plan, check = plan }) {
  if (!restFails.has(snapshot)) restFails.set(snapshot, dragValidity(check, snapshot.points, { ids: snapshot.ids ?? [] }) !== null);
  return restFails.get(snapshot);
}

/** Whether any cage of the base already fails the drag check at the base pose. */
export const restCrosses = (base) => base.cages.some(cageRestFails);

/**
 * Every delivered vertex of the base, re-posed on the surface of its own cage at the points
 * and stroke amounts of `snapshots` (a live probe entry's `cages`), into `outPositions` / `outNormals`
 * (3 per vertex, the delivery's layout).
 * @returns {boolean} false, writing nothing, when `snapshots` are not the base's
 *   topologies and stroke shapes, or their points are not usable
 */
export function deformCage(base, snapshots, outPositions, outNormals) {
  if (!base || !sameCages(base, snapshots)) return false;
  const n = 3 * base.ties.tri.length;
  if (outPositions.length !== n || outNormals.length !== n) return false;
  // Every surface before any write: a cage that fails leaves the outputs alone.
  let meshes;
  try { meshes = base.cages.map((c) => meshAt(c, snapshots[c.source])); } catch { return false; }
  base.cages.forEach((c, j) => {
    if (c.vertices?.length === 0) return;
    const { positions, indices, normals = vertexNormals(positions, indices, c.limitNormals) } = meshes[j];
    placeVertices(base.ties, c.vertices, indices, positions, normals, outPositions, outNormals);
  });
  return true;
}

/**
 * One cage's delivered vertices (`vertices`, null for all), placed from their ties on its
 * mesh: triangles `I`, positions `P` and vertex normals `N`.
 */
export function placeVertices({ tri, w }, vertices, I, P, N, outPositions, outNormals) {
  const count = vertices ? vertices.length : tri.length;
  for (let i = 0; i < count; i++) {
    const v = vertices ? vertices[i] : i;
    const s = 3 * tri[v], a = 3 * I[s], b = 3 * I[s + 1], c = 3 * I[s + 2];
    const w0 = w[2 * v], w1 = w[2 * v + 1], w2 = 1 - w0 - w1, o = 3 * v;
    outPositions[o] = w0 * P[a] + w1 * P[b] + w2 * P[c];
    outPositions[o + 1] = w0 * P[a + 1] + w1 * P[b + 1] + w2 * P[c + 1];
    outPositions[o + 2] = w0 * P[a + 2] + w1 * P[b + 2] + w2 * P[c + 2];
    const nx = w0 * N[a] + w1 * N[b] + w2 * N[c];
    const ny = w0 * N[a + 1] + w1 * N[b + 1] + w2 * N[c + 1];
    const nz = w0 * N[a + 2] + w1 * N[b + 2] + w2 * N[c + 2];
    const len = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
    outNormals[o] = nx / len; outNormals[o + 1] = ny / len; outNormals[o + 2] = nz / len;
  }
}
