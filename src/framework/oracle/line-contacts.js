// How close a declared line comes to the part's pieces (spec
// 2026-11-20-lines-rope-and-cable-design.md, phase 3c): the line's tube (contactRadius) against
// each piece's mesh, placed by the caller's matrices. Read at the measured pose by measure()
// and at each line sample of a sweep by sweep.js, whose clearance walks run after every row's
// length readings, on their own budget (oracle/lines.js LINE_CLEARANCE_BUDGET_MS).
//
// Reaches the BVH through collide/world.js, so it is imported only from oracle/sweep.js and
// oracle/measure.js (both loaded lazily by the worker), never from oracle/lines.js, lint or
// the worker's eager closure (test/worker-layering.test.js). The pieces' indexes are the
// caller's, built once with world.js's buildIndex and borrowed here; the tube's index is built
// per call and freed before it returns. JS BVHs throughout: no answer depends on the native core.
import { createCollisionWorld, buildIndex, disposeIndexes } from "../collide/world.js";
import { CONTACT_EPS } from "../collide/pairs.js";
import { tubeMesh, LINE_TUBE_SIDES } from "../lines/tube.js";

/** The most contacts one line's sweep reading carries; past it, `contactsCapped: true`. */
export const LINE_CONTACTS_MAX = 8;

/**
 * The radius of the tube a line of diameter `d` is checked with. The tube is a prism of
 * LINE_TUBE_SIDES flats; drawn at d / 2 (the display tube) its flats sit inside the round rope
 * by up to 3.4% of the radius, and a rope grazing a piece reads as clear. At this radius the
 * flats touch the rope's surface and the corners stand outside it, so a reading is never too
 * large: it is too small by at most 3.5% of the radius (0.1 mm on a 6 mm rope).
 */
export const contactRadius = (d) => d / 2 / Math.cos(Math.PI / LINE_TUBE_SIDES);

/** The names a line is checked against: `names` less the line's `allow` (unknown names ignored). */
export function queriedPieces(decl, names) {
  const allow = new Set(decl.allow ?? []);
  return names.filter((n) => !allow.has(n));
}

/**
 * Every piece of `names` the line is checked against (not in `decl.allow`, not excluded by a
 * `null` in `mats`, with an index in `pieces`), nearest first: `[{ b, distance, at }]`, `at`
 * the nearest point on the piece. `pieces`: name → buildIndex's `{ bvh, box }` in the mesh's
 * own frame; `mats`: world.js's mats contract (missing = identity). The tube is read in part
 * coordinates, at the identity. null when no piece is left to query. Throws when the line has
 * no diameter, or no centreline to draw a tube around (fewer than two distinct points).
 */
export function lineDistances(reading, decl, pieces, mats, names) {
  const queried = queriedPieces(decl, names).filter((n) => pieces.has(n) && mats.get(n) !== null);
  if (!queried.length) return null;
  if (!(Number.isFinite(reading.d) && reading.d > 0)) throw new Error(`line "${decl.name}" has no diameter`);
  const tubeName = `line:${decl.name}`;
  const mesh = tubeMesh(reading.points, { radius: contactRadius(reading.d), closed: reading.closed });
  // no tube (a source with no centreline): nothing was checked, which is not "clear"
  if (!mesh.indices.length) throw new Error(`line "${decl.name}" has no centreline to check`);
  const tube = buildIndex(mesh);
  try {
    const indexes = new Map([[tubeName, tube], ...queried.map((n) => [n, pieces.get(n)])]);
    // every piece is borrowed and the tube is first, so each pair reads (tube, piece)
    const world = createCollisionWorld({ indexes });
    try {
      return world.distances(mats, { names: [tubeName] }).map((r) => ({ b: r.b, distance: r.distance, at: r.pointB }));
    } finally { world.dispose(); }
  } finally { disposeIndexes([tube]); }
}

/** The nearest piece to the line: `{ distance, b, at }`, or null (lineDistances). */
export function lineClearance(reading, decl, pieces, mats, names) {
  const all = lineDistances(reading, decl, pieces, mats, names);
  return all?.[0] ?? null;
}

/** Whether a clearance reading is a contact for the line `decl`. */
export const inContact = (c, decl) => c != null && c.distance <= Math.max(decl.clearance, CONTACT_EPS);

/**
 * A line's clearance along a sweep, one sample at a time: `add(value, distances)` with
 * lineDistances' answer at that motion value; `result()` →
 * `{ minClearance, contacts, contactsCapped?, clearanceSamples }`.
 */
export function clearanceTally(decl) {
  let minClearance = null, samples = 0;
  const nearest = new Map(); // piece → its nearest reading in contact
  return {
    add(value, all) {
      samples++;
      if (!all?.length) return;
      const [first] = all;
      if (!minClearance || first.distance < minClearance.distance) minClearance = { distance: first.distance, b: first.b, at: first.at, value };
      for (const c of all) {
        if (!inContact(c, decl)) break; // nearest first: the rest are farther
        const had = nearest.get(c.b);
        if (!had || c.distance < had.distance) nearest.set(c.b, { b: c.b, distance: c.distance, at: c.at, value });
      }
    },
    result() {
      const all = [...nearest.values()].sort((x, y) => x.distance - y.distance || x.value - y.value);
      const out = { minClearance, contacts: all.slice(0, LINE_CONTACTS_MAX), clearanceSamples: samples };
      if (all.length > LINE_CONTACTS_MAX) out.contactsCapped = true;
      return out;
    },
  };
}
