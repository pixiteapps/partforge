import { buildBVH } from "../../src/framework/oracle/bvh.js";

// The area (mm²) of the skin with less than `thickness` of body under it, straight in: a flap
// standing off a body has it on both sides. `only(t)` picks the triangles that are looked at.
export function thinArea({ positions: P, indices: I }, thickness, only = () => true) {
  const tree = buildBVH({ positions: P, indices: I });
  let area = 0;
  for (let t = 0; 3 * t < I.length; t++) {
    if (!only(t)) continue;
    const [a, b, c] = [0, 1, 2].map((k) => P.subarray(3 * I[3 * t + k], 3 * I[3 * t + k] + 3));
    const u = [0, 1, 2].map((k) => b[k] - a[k]), v = [0, 1, 2].map((k) => c[k] - a[k]);
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]], l = Math.hypot(...n);
    if (l === 0) continue;
    const hit = tree.raycast([0, 1, 2].map((k) => (a[k] + b[k] + c[k]) / 3), n.map((x) => -x / l), { skipTri: t });
    if (hit && hit.t < thickness) area += l / 2;
  }
  return area;
}
