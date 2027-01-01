// Whether a closed mesh's skin has the body on one side of it and the outside on the other,
// everywhere: the check of k.subdiv's easing that shares no arithmetic with it. No triangle
// is tested against another. A point is put just under the middle of each triangle and one
// just over it, and the winding number at both is counted, as how often a line from the point
// leaves the body less how often it enters: 1 under the skin and 0 over it, unless the skin
// has passed through itself there.

// A direction that no edge of a body made of round numbers lies along, and the plane across it.
const unit = (v) => { const l = Math.hypot(...v); return v.map((x) => x / l); };
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const D = unit([0.3141592, 0.5772157, 0.7539822]), U = unit(cross(D, [0.9, -0.31, 0.17])), V = cross(D, U);

/**
 * The triangles whose skin is not the body's border: numbers, ascending.
 * @param {{ positions: ArrayLike<number>, indices: ArrayLike<number> }} mesh  closed
 * @param {{ off?: number, only?: (t: number) => boolean }} [options]  how far (mm) over and
 *   under a triangle the points are, at most; which triangles to ask about; and where on each,
 *   as shares of its corners
 */
export function wrongSided({ positions: P, indices: I }, { off = 1e-5, only = () => true, places = [[1 / 3, 1 / 3, 1 / 3]] } = {}) {
  const T = I.length / 3, N = P.length / 3, flat = new Float64Array(3 * N);
  let u0 = Infinity, v0 = Infinity, u1 = -Infinity, v1 = -Infinity;
  for (let i = 0; i < N; i++) {
    const p = [P[3 * i], P[3 * i + 1], P[3 * i + 2]], u = dot(p, U), v = dot(p, V);
    flat[3 * i] = u; flat[3 * i + 1] = v; flat[3 * i + 2] = dot(p, D);
    u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v);
  }
  // The triangles as seen along D, in square cells.
  const across = Math.max(1, Math.ceil(Math.sqrt(T))), size = Math.max(u1 - u0, v1 - v0) / across || 1, cells = Array.from({ length: (across + 1) ** 2 }, () => []);
  const cell = (x, low) => Math.min(across, Math.max(0, Math.floor((x - low) / size)));
  for (let t = 0; t < T; t++) {
    const [a, b, c] = [0, 1, 2].map((k) => 3 * I[3 * t + k]);
    const top = cell(Math.max(flat[a], flat[b], flat[c]), u0), right = cell(Math.max(flat[a + 1], flat[b + 1], flat[c + 1]), v0);
    for (let i = cell(Math.min(flat[a], flat[b], flat[c]), u0); i <= top; i++)
      for (let j = cell(Math.min(flat[a + 1], flat[b + 1], flat[c + 1]), v0); j <= right; j++) cells[i * (across + 1) + j].push(t);
  }
  const winding = (u, v, d) => {
    let turns = 0;
    for (const t of cells[cell(u, u0) * (across + 1) + cell(v, v0)]) {
      const a = 3 * I[3 * t], b = 3 * I[3 * t + 1], c = 3 * I[3 * t + 2];
      const side = (p, q) => (flat[q] - flat[p]) * (v - flat[p + 1]) - (flat[q + 1] - flat[p + 1]) * (u - flat[p]);
      const x = side(b, c), y = side(c, a), z = side(a, b), sum = x + y + z;
      if (!((x > 0 && y > 0 && z > 0) || (x < 0 && y < 0 && z < 0))) continue;
      if ((x * flat[a + 2] + y * flat[b + 2] + z * flat[c + 2]) / sum > d) turns += Math.sign(sum);
    }
    return turns;
  };
  const wrong = [];
  for (let t = 0; t < T; t++) {
    if (!only(t)) continue;
    const [a, b, c] = [0, 1, 2].map((k) => { const i = 3 * I[3 * t + k]; return [P[i], P[i + 1], P[i + 2]]; });
    const e = b.map((x, k) => x - a[k]), f = c.map((x, k) => x - a[k]), n = cross(e, f), area = Math.hypot(...n);
    const longest = Math.max(Math.hypot(...e), Math.hypot(...f), Math.hypot(...b.map((x, k) => x - c[k])));
    if (!(area > 1e-9 * longest * longest)) continue;   // no side to be on
    const by = Math.min(off, (0.01 * area) / longest) / area;
    const at = ([x, y, z], s) => { const p = a.map((q, k) => x * q + y * b[k] + z * c[k] + s * by * n[k]); return winding(dot(p, U), dot(p, V), dot(p, D)); };
    if (places.some((place) => at(place, -1) !== 1 || at(place, 1) !== 0)) wrong.push(t);
  }
  return Uint32Array.from(wrong);
}
