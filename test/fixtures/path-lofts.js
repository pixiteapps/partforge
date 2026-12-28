// k.loftSmooth({ path }) cases built on both backends, with the volume each must land on.
// Exact values: a section carried square along a path sweeps (area x path length) when its
// centroid is on the path (Pappus); a cone frustum's area averages the same way.
const n = (radius, at, sides = 64) => ({ sides, radius, ...(at == null ? {} : { at }) });
const arc = (R, deg, steps) => Array.from({ length: steps + 1 }, (_, i) => {
  const a = (deg * Math.PI * i) / steps / 180;
  return [R * Math.sin(a), 0, R * Math.cos(a) - R];
});
const len = (R, deg) => (R * deg * Math.PI) / 180;
export const PATHS = {
  elbow: { opts: { sections: [n(8), n(8)], path: arc(40, 90, 6) }, volume: Math.PI * 64 * len(40, 90) },
  "growing elbow": { opts: { sections: [n(5), n(10)], path: arc(60, 120, 8) },
    volume: (Math.PI * (25 + 50 + 100) / 3) * len(60, 120) },
  "straight, as a plain loft": { opts: { sections: [n(8), n(8)], path: [[0, 0, 0], [0, 0, 30]] }, volume: Math.PI * 64 * 30 },
};
export { arc };
