// A seeded PRNG and k-means over n-dimensional points, for the image tracer.
// The same points and seed give the same answer on every run: the tracer may
// not use Math.random (a trace must be made again byte for byte).

/** mulberry32: a small fixed PRNG, values in [0, 1). */
export function prng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * k-means, started by the k-means++ rule.
 * @param {Float32Array} points n·dim values
 * @returns {{ centers: Float32Array, assign: Uint8Array }} k·dim centres; a centre index a point
 */
export function kmeans(points, dim, k, { seed = 1, rounds = 20 } = {}) {
  const n = Math.floor(points.length / dim);
  const centers = new Float64Array(k * dim);
  const assign = new Uint8Array(n);
  if (n === 0) return { centers: new Float32Array(centers), assign };
  const rand = prng(seed);

  const dist2 = (i, c) => {
    let s = 0;
    for (let d = 0; d < dim; d++) {
      const v = points[i * dim + d] - centers[c * dim + d];
      s += v * v;
    }
    return s;
  };
  const setCenter = (c, i) => {
    for (let d = 0; d < dim; d++) centers[c * dim + d] = points[i * dim + d];
  };

  // k-means++: each next centre is a point drawn with weight its squared
  // distance to the nearest centre so far.
  setCenter(0, Math.floor(rand() * n));
  const nearest = new Float64Array(n).fill(Infinity);
  for (let c = 1; c < k; c++) {
    let total = 0;
    for (let i = 0; i < n; i++) {
      const d = dist2(i, c - 1);
      if (d < nearest[i]) nearest[i] = d;
      total += nearest[i];
    }
    let pick = n - 1;
    if (total > 0) {
      let target = rand() * total;
      for (let i = 0; i < n; i++) {
        target -= nearest[i];
        if (target <= 0) { pick = i; break; }
      }
    } else {
      pick = Math.floor(rand() * n);
    }
    setCenter(c, pick);
  }

  const sums = new Float64Array(k * dim);
  const counts = new Uint32Array(k);
  for (let round = 0; round < rounds; round++) {
    let moved = 0;
    sums.fill(0);
    counts.fill(0);
    for (let i = 0; i < n; i++) {
      let best = 0, bestD = Infinity;
      for (let c = 0; c < k; c++) {
        const d = dist2(i, c);
        if (d < bestD) { bestD = d; best = c; }
      }
      if (assign[i] !== best) { assign[i] = best; moved++; }
      counts[best]++;
      for (let d = 0; d < dim; d++) sums[best * dim + d] += points[i * dim + d];
    }
    for (let c = 0; c < k; c++) {
      if (counts[c] === 0) continue;                       // an empty cluster keeps its centre
      for (let d = 0; d < dim; d++) centers[c * dim + d] = sums[c * dim + d] / counts[c];
    }
    if (round > 0 && moved === 0) break;
  }
  return { centers: new Float32Array(centers), assign };
}
