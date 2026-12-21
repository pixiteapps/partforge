// A name follows the actual point array into the recorder. Keep metadata
// outside the geometry so it never affects kernel arguments or cache hashes.
const outlines = new WeakMap();

export function namedOutline(label, points, parameters = {}) {
  outlines.set(points, { label, parameters });
  return points;
}

export const outlineInfo = points => outlines.get(points);
