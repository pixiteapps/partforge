// A closed quad mesh of any size for the cage tests: a cube of n × n quads a side, its
// points pushed out onto a sphere. 6·n² faces (n = 18 → 1,944, just under
// MAX_CAGE_FACES), 6·n² + 2 points, every face wound counter-clockwise seen from outside.
export function quadSphere(n, radius = 50) {
  const points = [], faces = [], index = new Map();
  // The point at lattice position (each coordinate 0 … n), shared by every face that meets it.
  const pointAt = (at) => {
    const key = at.join();
    if (!index.has(key)) {
      const q = at.map((x) => (2 * x) / n - 1);
      const r = radius / Math.hypot(...q);
      index.set(key, points.length);
      points.push(q.map((x) => x * r + 0));   // + 0: no negative zero, as snapshot() reports it
    }
    return index.get(key);
  };
  for (let axis = 0; axis < 3; axis++) for (const side of [0, n]) {
    const u = (axis + 1) % 3, v = (axis + 2) % 3;
    const at = (i, j) => { const p = [0, 0, 0]; p[axis] = side; p[u] = i; p[v] = j; return pointAt(p); };
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
      const quad = [at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j + 1)];
      faces.push(side ? quad : quad.reverse());
    }
  }
  return { points, faces };
}
