// k.mesh's input: a finished closed surface as points and faces, read into flat arrays and
// checked. Pure (no kernel, no three.js): both the probe's hash and the Manifold backend read it.
//
//   points  a list of [x, y, z], or one flat array x, y, z, x, y, z, … (plain or typed), mm
//   faces   a list of [a, b, c] or [a, b, c, d], or one flat array of triangles a, b, c, …
//           counter-clockwise seen from outside
//
// A four-point face is cut along its shorter diagonal. The surface must be closed: every edge
// is walked once each way by exactly two faces. A surface turned inside out as a whole is
// turned back (loft's rule); one with some faces turned the wrong way is an open edge, and
// throws. It is NOT checked for passing through itself: that costs more than the import.

const fail = (msg) => { throw new Error(`mesh: ${msg}`); };
const isFlat = (a) => ArrayBuffer.isView(a) || typeof a[0] === "number";
const isList = (a) => (Array.isArray(a) || (ArrayBuffer.isView(a) && typeof a.length === "number")) && a.length > 0;

function readPoints(points) {
  if (!isList(points)) fail("points must be a list of [x, y, z] in mm, or a flat array x, y, z, …");
  let out;
  if (isFlat(points)) {
    if (points.length % 3) fail(`a flat points array holds x, y, z for each point, so its length must be a multiple of 3, not ${points.length}`);
    out = Float64Array.from(points);
  } else {
    out = new Float64Array(points.length * 3);
    for (let i = 0; i < points.length; i++) {
      const p = points[i];
      if (!p || p.length !== 3) fail(`points[${i}] must be [x, y, z]`);
      out[i * 3] = p[0]; out[i * 3 + 1] = p[1]; out[i * 3 + 2] = p[2];
    }
  }
  for (let i = 0; i < out.length; i++) if (!Number.isFinite(out[i])) fail(`points[${Math.floor(i / 3)}] is not three finite numbers`);
  return out;
}

const at = (P, i) => `(${[0, 1, 2].map((k) => +P[i * 3 + k].toFixed(3)).join(", ")})`;

function readFaces(faces, P) {
  if (!isList(faces)) fail("faces must be a list of [a, b, c] or [a, b, c, d] point indices, or a flat array of triangles");
  const n = P.length / 3, out = [];
  const check = (f, a, i) => { if (!Number.isInteger(a) || a < 0 || a >= n) fail(`faces[${f}][${i}] is ${a}, not the index of one of the ${n} points`); };
  const d2 = (a, b) => (P[a * 3] - P[b * 3]) ** 2 + (P[a * 3 + 1] - P[b * 3 + 1]) ** 2 + (P[a * 3 + 2] - P[b * 3 + 2]) ** 2;
  if (isFlat(faces)) {
    if (faces.length % 3) fail(`a flat faces array holds three point indices for each triangle, so its length must be a multiple of 3, not ${faces.length}`);
    for (let t = 0; t < faces.length; t += 3) {
      const a = faces[t], b = faces[t + 1], c = faces[t + 2], f = t / 3;
      check(f, a, 0); check(f, b, 1); check(f, c, 2);
      if (a === b || b === c || c === a) fail(`faces[${f}] uses a point twice`);
    }
    return Uint32Array.from(faces);
  }
  for (let f = 0; f < faces.length; f++) {
    const q = faces[f];
    if (!q || (q.length !== 3 && q.length !== 4)) fail(`faces[${f}] must have three or four points`);
    for (let i = 0; i < q.length; i++) check(f, q[i], i);
    if (new Set(q).size !== q.length) fail(`faces[${f}] uses a point twice`);
    const [a, b, c, d] = q;
    if (q.length === 3) out.push(a, b, c);
    else if (d2(a, c) <= d2(b, d)) out.push(a, b, c, a, c, d);
    else out.push(a, b, d, b, c, d);
  }
  return Uint32Array.from(out);
}

// Every directed edge once, with its reverse. Edges are bucketed by their first point in
// flat arrays, so a surface of 300,000 triangles needs no hash map.
function checkClosed(P, T) {
  const n = P.length / 3, start = new Uint32Array(n + 1);
  for (let i = 0; i < T.length; i++) start[T[i] + 1]++;
  for (let i = 0; i < n; i++) start[i + 1] += start[i];
  const fill = start.slice(0, n), to = new Uint32Array(T.length);
  for (let t = 0; t < T.length; t += 3) for (let e = 0; e < 3; e++) to[fill[T[t + e]]++] = T[t + ((e + 1) % 3)];
  const count = (a, b) => { let c = 0; for (let i = start[a]; i < start[a + 1]; i++) if (to[i] === b) c++; return c; };
  for (let a = 0; a < n; a++) for (let i = start[a]; i < start[a + 1]; i++) {
    const b = to[i], same = count(a, b), back = count(b, a);
    if (same === 1 && back === 1) continue;
    const edge = `the edge from point ${a} ${at(P, a)} to point ${b} ${at(P, b)}`;
    if (same + back === 1) fail(`the surface is open: ${edge} has a face on one side only`);
    if (same + back === 2) fail(`the two faces at ${edge} face opposite ways: list every face counter-clockwise seen from outside`);
    fail(`${edge} is shared by ${same + back} faces, not two`);
  }
}

/** The input as { positions: Float64Array, indices: Uint32Array }, outward, or a throw. */
export function readSurfaceMesh(options) {
  if (!options || typeof options !== "object") fail("expected { points, faces }");
  for (const key of Object.keys(options)) if (key !== "points" && key !== "faces") fail(`unknown option "${key}" (the options are points and faces)`);
  const positions = readPoints(options.points), indices = readFaces(options.faces, positions);
  checkClosed(positions, indices);
  let volume = 0;
  for (let t = 0; t < indices.length; t += 3) {
    const a = indices[t] * 3, b = indices[t + 1] * 3, c = indices[t + 2] * 3, P = positions;
    volume += P[a] * (P[b + 1] * P[c + 2] - P[b + 2] * P[c + 1]) - P[a + 1] * (P[b] * P[c + 2] - P[b + 2] * P[c]) + P[a + 2] * (P[b] * P[c + 1] - P[b + 1] * P[c]);
  }
  if (volume === 0) fail("the surface encloses no volume");
  if (volume < 0) for (let t = 0; t < indices.length; t += 3) { const b = indices[t + 1]; indices[t + 1] = indices[t + 2]; indices[t + 2] = b; }
  return { positions, indices };
}

/**
 * A content key for the input as given, over the numbers' own bits: two 32-bit lanes, since a
 * collision would hand a build the wrong solid. Cheap enough to run on every dry run, where
 * hashing the arrays as text would not be. Never throws: an input it cannot read keys as its shape.
 */
export function meshKey(options) {
  let a = 0x811c9dc5, b = 0x9e3779b9;
  const f = new Float64Array(1), w = new Uint32Array(f.buffer);
  const add = (x) => {
    f[0] = typeof x === "number" ? x : NaN;
    a = Math.imul(a ^ w[0], 0x01000193); a = Math.imul(a ^ w[1], 0x01000193); a ^= a >>> 15;
    b = Math.imul(b ^ w[1], 0x85ebca6b); b = Math.imul(b ^ w[0], 0xc2b2ae35); b ^= b >>> 13;
  };
  for (const list of [options?.points, options?.faces]) {
    const n = list?.length ?? -1;
    add(n);
    for (let i = 0; i < n; i++) {
      const x = list[i];
      if (x && typeof x === "object") { add(x.length); for (let j = 0; j < x.length; j++) add(x[j]); } else add(x);
    }
  }
  return `${(a >>> 0).toString(36)}.${(b >>> 0).toString(36)}`;
}
