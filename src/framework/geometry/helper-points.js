// The mark partforge's own point-list helpers (circlePolygon, offsetPolygon, …) put on
// the arrays they return, so lint's sampled-curve-profile note can tell a helper's
// points from a curve the author sampled by hand. A LEAF: no imports, because both
// polygon.js and the lint probe read it, and lint may reach no geometry module.
//
// The mark is a non-enumerable own property under a REGISTERED symbol, not module
// state: partforge-cloud's part worker holds two instances of this code, and an array
// one instance makes must read as marked in the other (Symbol.for is shared across
// them; a WeakSet would not be). Non-enumerable and symbol-keyed, it is invisible to
// JSON.stringify, Object.keys, structuredClone and deep equality, so a marked array
// hashes and compares exactly like an unmarked one. A copy (map, slice, spread) drops
// it — the copy is the author's, not the helper's.
const HELPER_POINTS = Symbol.for("partforge.helperPoints");

// Mark `pts` (an array) as a helper's output and return it. A frozen or otherwise
// non-extensible array is returned unmarked rather than throwing.
export function markHelperPoints(pts) {
  if (Array.isArray(pts) && Object.isExtensible(pts) && !Object.hasOwn(pts, HELPER_POINTS))
    Object.defineProperty(pts, HELPER_POINTS, { value: true });
  return pts;
}

export const isHelperPoints = (pts) => {
  try { return pts !== null && typeof pts === "object" && pts[HELPER_POINTS] === true; } catch { return false; }
};
