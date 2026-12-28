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
// A live cage whose topology is not the base's (an extrude a slider added, a face count
// changed) is refused, whichever cage of the body it is: deformCage writes nothing and
// answers false, and the controller falls back to the exact build.
//
// Pure: no DOM, no kernel, worker-safe.
import { subdivPlan, applySubdivPlan, topologyKey, sameTopology } from "../geometry/subdiv/surface.js";
import { MAX_TIED_CAGES, TIE_WEIGHTS, tiesHold, tiesHoldFor } from "../geometry/subdiv/ties.js";
import { dragValidity } from "../geometry/subdiv/index.js";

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

// Is `live` this base cage's topology? Exact, never a hash. The common case (the same
// faces listed in the same order, no creases) is answered without re-canonicalising
// the base; anything else goes to sameTopology.
function sameCage(snapshot, pointCount, live) {
  if (!live || !Array.isArray(live.points) || live.points.length !== pointCount) return false;
  const noCreases = !(snapshot.creases?.length) && !(live.creases?.length);
  if (noCreases && sameFaces(snapshot.faces, live.faces)) return true;
  return sameTopology(snapshot, live);
}

// Is a live probe entry's `cages` list the base's, cage for cage?
const sameCages = (base, live) => Array.isArray(live) && live.length === base.cages.length
  && base.cages.every((c, j) => sameCage(c.snapshot, base.pointCounts[j], live[c.source]));

// The ties' cages: the list, or the one cage whose key and level sit at the top.
const tiedCages = (ties) => ties.cages ?? [{ key: ties.key, level: ties.level }];

/**
 * Whether `ties` were made against these snapshots' topologies: well-formed, and the same
 * topology keys, as many of each, in any order. Cheap (no plan): the skin controller asks it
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
  const keys = snapshots.map(topologyKey);
  return tied.every(({ key }) => {
    const i = keys.indexOf(key);
    if (i >= 0) keys.splice(i, 1);
    return i >= 0;
  });
}

// Each cage's delivered vertices, or null when a vertex names a cage past the list. One
// cage has every vertex and needs no list (`vertices` null).
function verticesByCage(ties, count) {
  if (!ties.cages) return [null];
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

// Do the vertices `list`, tied to a cage of this plan, lie where the plan's rest surface
// puts them (subdiv/ties.js's tiesHold)?
function holdsOn({ plan, rest }, ties, list, positions) {
  const own = { tri: new Uint32Array(list.length), w: new Float32Array(TIE_WEIGHTS * list.length) };
  const at = new Float32Array(3 * list.length);
  list.forEach((v, i) => {
    own.tri[i] = ties.tri[v];
    own.w[2 * i] = ties.w[2 * v]; own.w[2 * i + 1] = ties.w[2 * v + 1];
    at[3 * i] = positions[3 * v]; at[3 * i + 1] = positions[3 * v + 1]; at[3 * i + 2] = positions[3 * v + 2];
  });
  return tiesHold(own, at, rest.positions, plan.indices);
}

/**
 * A cage base for a delivery's ties, or null when the ties were not made against these
 * snapshots' topologies, or do not fit their plans, or cannot be matched to them.
 *
 * Matching: a cage of the ties takes the snapshot with its topology key. Where several cages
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
 * @param {object} ties  one cage's { key, level, tri, w }, or several cages' { cages, cage, tri, w }
 * @param {Float32Array} positions  the delivered positions, read only to tell cages with one
 *   key apart
 * @returns {{ cages: { snapshot: object, plan: object, limitNormals: Float64Array, source: number,
 *   vertices: Uint32Array | null }[], ties: object, pointCounts: number[] } | null} `cages` by the
 *   ties' cage index; `source` is the cage's index in `snapshots`; `vertices` null means all
 */
export function makeCageBase(snapshots, ties, positions) {
  if (!tiesFitCages(snapshots, ties)) return null;
  const tied = tiedCages(ties);
  const lists = verticesByCage(ties, tied.length);
  if (!lists) return null;
  const keys = snapshots.map(topologyKey);
  const unused = new Set(keys.keys());
  const surfaces = new Map();   // "snapshot:level" -> { plan, rest }
  const surfaceOf = (i, level) => {
    const id = `${i}:${level}`;
    if (!surfaces.has(id)) surfaces.set(id, { plan: subdivPlan(snapshots[i], level), rest: null });
    return surfaces.get(id);
  };
  const lieOn = (i, j) => {
    const surface = surfaceOf(i, tied[j].level);
    if (lists[j].some((v) => ties.tri[v] >= surface.plan.indices.length / 3)) return false;
    surface.rest ??= applySubdivPlan(surface.plan, snapshots[i].points);
    return holdsOn(surface, ties, lists[j], positions);
  };
  const empty = (j) => lists[j]?.length === 0;
  const cages = new Array(tied.length);
  try {
    for (const j of [...tied.keys()].sort((a, b) => empty(a) - empty(b))) {
      const { key, level } = tied[j];
      let fits = [...unused].filter((i) => keys[i] === key);
      if (!empty(j) && keys.indexOf(key) !== keys.lastIndexOf(key)) {
        if (positions?.length !== 3 * ties.tri.length) return null;
        fits = fits.filter((i) => lieOn(i, j));
        if (fits.length !== 1) return null;
      }
      if (!fits.length) return null;
      const [source] = fits;
      unused.delete(source);
      const { plan } = surfaceOf(source, level);
      // Scratch for the limit mesh's vertex normals, reused by every deform.
      cages[j] = { snapshot: snapshots[source], plan, limitNormals: new Float64Array(3 * limitCount(plan)), source, vertices: lists[j] };
    }
  } catch { return null; }
  for (let v = 0; v < ties.tri.length; v++) {
    if (ties.tri[v] >= cages[ties.cages ? ties.cage[v] : 0].plan.indices.length / 3) return null;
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
 * its cage's REST surface (the base snapshot's own points) lands within TIE_TOLERANCE of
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
  try { rest = base.cages.map((c) => applySubdivPlan(c.plan, c.snapshot.points)); } catch { return false; }
  return base.ties.cages ? tiesHoldFor(base.ties, positions, rest, opts)
    : tiesHold(base.ties, positions, rest[0].positions, rest[0].indices, opts);
}

// Vertex normals of a triangle mesh, into `out`: each triangle adds its unit normal to
// its three corners (a degenerate triangle adds nothing), then each sum is normalised.
function vertexNormals(P, I, out) {
  out.fill(0);
  for (let t = 0; t < I.length; t += 3) {
    const a = 3 * I[t], b = 3 * I[t + 1], c = 3 * I[t + 2];
    const e1x = P[b] - P[a], e1y = P[b + 1] - P[a + 1], e1z = P[b + 2] - P[a + 2];
    const e2x = P[c] - P[a], e2y = P[c + 1] - P[a + 1], e2z = P[c + 2] - P[a + 2];
    let nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x;
    const l = Math.sqrt(nx * nx + ny * ny + nz * nz);
    if (!(l > 0)) continue;
    nx /= l; ny /= l; nz /= l;
    out[a] += nx; out[a + 1] += ny; out[a + 2] += nz;
    out[b] += nx; out[b + 1] += ny; out[b + 2] += nz;
    out[c] += nx; out[c + 1] += ny; out[c + 2] += nz;
  }
  // Normalised before interpolation, so a corner with many triangles around it does not
  // outweigh the vertex's own place on its triangle.
  for (let i = 0; i < out.length; i += 3) {
    const len = Math.sqrt(out[i] * out[i] + out[i + 1] * out[i + 1] + out[i + 2] * out[i + 2]);
    if (len > 0) { out[i] /= len; out[i + 1] /= len; out[i + 2] /= len; }
  }
  return out;
}

/**
 * Whether the base may draw the pose of `snapshots`, a live probe entry's `cages` (the drag
 * validity check, subdiv/index.js's dragValidity, on each cage's plan). Undefined when they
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
    const bad = dragValidity(c.plan, snapshots[c.source].points, { ids: c.snapshot.ids ?? [] });
    if (bad && !(excuseRest && cageRestFails(c))) return bad;
  }
  return null;
}

// Whether a cage's base pose fails the drag check itself: asked once per base snapshot, and
// only when something needs to know (a refused pose), so a sound body never pays for it.
const restFails = new WeakMap();   // base snapshot -> boolean
function cageRestFails({ snapshot, plan }) {
  if (!restFails.has(snapshot)) restFails.set(snapshot, dragValidity(plan, snapshot.points, { ids: snapshot.ids ?? [] }) !== null);
  return restFails.get(snapshot);
}

/** Whether any cage of the base already fails the drag check at the base pose. */
export const restCrosses = (base) => base.cages.some(cageRestFails);

/**
 * Every delivered vertex of the base, re-posed on the smooth surface of its own cage at the
 * points of `snapshots` (a live probe entry's `cages`), into `outPositions` / `outNormals`
 * (3 per vertex, the delivery's layout).
 * @returns {boolean} false, writing nothing, when `snapshots` are not the base's topologies
 *   or their points are not usable
 */
export function deformCage(base, snapshots, outPositions, outNormals) {
  if (!base || !sameCages(base, snapshots)) return false;
  const n = 3 * base.ties.tri.length;
  if (outPositions.length !== n || outNormals.length !== n) return false;
  // Every surface before any write: a cage that fails leaves the outputs alone.
  let surfaces;
  try { surfaces = base.cages.map((c) => applySubdivPlan(c.plan, snapshots[c.source].points).positions); } catch { return false; }
  base.cages.forEach((c, j) => {
    if (c.vertices?.length !== 0) placeVertices(c, surfaces[j], base.ties, outPositions, outNormals);
  });
  return true;
}

// One cage's vertices, placed on its limit mesh at positions `P`, with their normals.
function placeVertices({ plan, limitNormals, vertices }, P, { tri, w }, outPositions, outNormals) {
  const I = plan.indices, N = vertexNormals(P, I, limitNormals);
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
