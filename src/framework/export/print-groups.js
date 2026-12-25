// Which pieces of a 3MF export are ONE multi-colour print. A views-map piece
// exports as built and the bed layout then moves every piece apart, which is
// right for a box and its lid and wrong for a base and the colour inlays that
// sit in it: those are printed together, each colour from its own filament, and
// must stay where they were built.
//
// Two pieces belong together when all three hold:
//
// - they have different colours (pieces of one colour that should fuse are one
//   sub-part already, so same-coloured neighbours are separate pieces);
// - they TOUCH: somewhere a face of one lies on a face of the other, the two
//   facing opposite ways, over more than CONTACT_MIN_AREA;
// - they do not overlap: no point just inside one piece's surface is inside
//   the other as well. This holds across the whole group — a piece joins only when it
//   overlaps none of the pieces already in it, whatever their colours, so a
//   group never holds two pieces that claim the same space.
//
// The third is what keeps apart the usual views-map part, whose pieces are all
// built over the same origin. A box and its lid there share planes but face the
// same way; an insert that fits its cavity wall to wall still sits in the floor.
//
// Read from the export meshes alone, so the export can free each solid as soon
// as it is meshed (feedback #212). Contact is found only where the two meshes
// carry the same planes — true when one piece was cut by the other's shape, the
// way an inlay's pocket is made. Two curved walls tessellated differently do
// not register, and those pieces are laid out apart as before.
//
// A part can also say which pieces are one print: sub-parts that share an
// `export.group` are one group, whatever their colours and whether or not they
// touch, and the rule above is then applied only to the pieces that name none.
//
// Pure and import-free.

const PLANE_QUANTUM = 1e3; // planes match to 0.001 in each normal component and 0.001 mm in offset
const CONTACT_MIN_AREA = 0.05; // mm² of shared face before two pieces count as touching
const BOX_TOLERANCE = 1e-3; // mm
const INSIDE_STEP = 0.02; // mm a sample point sits beneath its face; an overlap shallower than this is contact
const INSIDE_SAMPLES = 48; // per piece, per direction
// Two unrelated directions, neither along an axis nor a common chamfer: a point is
// inside only when both rays say so, so one ray grazing an edge decides nothing.
const RAYS = [[0.5257311, 0.2110867, 0.8240475], [-0.3312691, 0.8845152, -0.3285134]];

const triangleCount = (m) => m.indices.length / 3;

const boxesNear = (a, b) => [0, 1, 2].every((i) => a.min[i] <= b.max[i] + BOX_TOLERANCE && b.min[i] <= a.max[i] + BOX_TOLERANCE);

const sharedRegion = (a, b) => ({
  min: [0, 1, 2].map((i) => Math.max(a.min[i], b.min[i]) - BOX_TOLERANCE),
  max: [0, 1, 2].map((i) => Math.min(a.max[i], b.max[i]) + BOX_TOLERANCE),
});

// Triangle t of mesh m into `out`: its corners, unit normal and plane offset.
// False for a triangle with no area.
function readTriangle(m, t, out) {
  const P = m.positions, I = m.indices;
  const a = I[t * 3] * 3, b = I[t * 3 + 1] * 3, c = I[t * 3 + 2] * 3;
  const v = out.v;
  v[0] = P[a]; v[1] = P[a + 1]; v[2] = P[a + 2];
  v[3] = P[b]; v[4] = P[b + 1]; v[5] = P[b + 2];
  v[6] = P[c]; v[7] = P[c + 1]; v[8] = P[c + 2];
  const ux = v[3] - v[0], uy = v[4] - v[1], uz = v[5] - v[2];
  const wx = v[6] - v[0], wy = v[7] - v[1], wz = v[8] - v[2];
  const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
  const len = Math.hypot(nx, ny, nz);
  if (!(len > 1e-12)) return false;
  out.n[0] = nx / len; out.n[1] = ny / len; out.n[2] = nz / len;
  out.d = out.n[0] * v[0] + out.n[1] * v[1] + out.n[2] * v[2];
  return true;
}

const newTriangle = () => ({ v: new Float64Array(9), n: [0, 0, 0], d: 0 });

function inRegion(tri, region) {
  const v = tri.v;
  for (let i = 0; i < 3; i++) {
    if (Math.max(v[i], v[i + 3], v[i + 6]) < region.min[i] || Math.min(v[i], v[i + 3], v[i + 6]) > region.max[i]) return false;
  }
  return true;
}

const q = (x) => Math.round(x * PLANE_QUANTUM);
const planeKey = (nx, ny, nz, d) => `${nx},${ny},${nz},${d}`;

// Area two coplanar triangles share. `drop` is the axis their plane's normal
// leans along most: both are flattened along it, one is clipped by the other's
// three edges, and the flat area is scaled back up.
function sharedArea(s, t, drop) {
  const iu = (drop + 1) % 3, iv = (drop + 2) % 3;
  let poly = [];
  for (let k = 0; k < 9; k += 3) poly.push(s.v[k + iu], s.v[k + iv]);
  const clip = [];
  for (let k = 0; k < 9; k += 3) clip.push(t.v[k + iu], t.v[k + iv]);
  const turn = (clip[2] - clip[0]) * (clip[5] - clip[1]) - (clip[3] - clip[1]) * (clip[4] - clip[0]);
  const sign = turn < 0 ? -1 : 1;
  for (let e = 0; e < 3 && poly.length; e++) {
    const ax = clip[e * 2], ay = clip[e * 2 + 1];
    const bx = clip[((e + 1) % 3) * 2], by = clip[((e + 1) % 3) * 2 + 1];
    const side = (x, y) => sign * ((bx - ax) * (y - ay) - (by - ay) * (x - ax));
    const next = [];
    for (let k = 0; k < poly.length; k += 2) {
      const px = poly[k], py = poly[k + 1];
      const qx = poly[(k + 2) % poly.length], qy = poly[(k + 3) % poly.length];
      const sp = side(px, py), sq = side(qx, qy);
      if (sp >= 0) next.push(px, py);
      if ((sp > 0 && sq < 0) || (sp < 0 && sq > 0)) {
        const f = sp / (sp - sq);
        next.push(px + (qx - px) * f, py + (qy - py) * f);
      }
    }
    poly = next;
  }
  let twice = 0;
  for (let k = 0; k < poly.length; k += 2) {
    twice += poly[k] * poly[(k + 3) % poly.length] - poly[(k + 2) % poly.length] * poly[k + 1];
  }
  return Math.abs(twice) / 2 / Math.abs(s.n[drop]);
}

// True when a and b share more than CONTACT_MIN_AREA of face, facing opposite
// ways. The smaller mesh's triangles are tabled by plane; the larger is walked
// once against the table, so memory follows the smaller piece.
function touching(a, b) {
  const [small, large] = triangleCount(a) <= triangleCount(b) ? [a, b] : [b, a];
  const region = sharedRegion(a.box, b.box);
  const table = new Map();
  const tri = newTriangle(), other = newTriangle();
  for (let t = 0, n = triangleCount(small); t < n; t++) {
    if (!readTriangle(small, t, tri) || !inRegion(tri, region)) continue;
    const key = planeKey(q(tri.n[0]), q(tri.n[1]), q(tri.n[2]), q(tri.d));
    const list = table.get(key);
    if (list) list.push(t);
    else table.set(key, [t]);
  }
  if (table.size === 0) return false;
  let area = 0;
  for (let t = 0, n = triangleCount(large); t < n; t++) {
    if (!readTriangle(large, t, tri) || !inRegion(tri, region)) continue;
    // The facing plane: this one's normal and offset, negated. The offset is
    // also tried one quantum either side, for a pair that straddles a boundary.
    const nx = q(-tri.n[0]), ny = q(-tri.n[1]), nz = q(-tri.n[2]), d = q(-tri.d);
    const drop = Math.abs(tri.n[0]) >= Math.abs(tri.n[1]) && Math.abs(tri.n[0]) >= Math.abs(tri.n[2]) ? 0 : Math.abs(tri.n[1]) >= Math.abs(tri.n[2]) ? 1 : 2;
    for (let step = -1; step <= 1; step++) {
      const list = table.get(planeKey(nx, ny, nz, d + step));
      if (!list) continue;
      for (const s of list) {
        readTriangle(small, s, other);
        area += sharedArea(tri, other, drop);
        if (area > CONTACT_MIN_AREA) return true;
      }
    }
  }
  return false;
}

// Möller–Trumbore, counting crossings ahead of the origin.
function crossings(m, ox, oy, oz, dir) {
  const P = m.positions, I = m.indices;
  const [dx, dy, dz] = dir;
  let count = 0;
  for (let k = 0; k < I.length; k += 3) {
    const a = I[k] * 3, b = I[k + 1] * 3, c = I[k + 2] * 3;
    const e1x = P[b] - P[a], e1y = P[b + 1] - P[a + 1], e1z = P[b + 2] - P[a + 2];
    const e2x = P[c] - P[a], e2y = P[c + 1] - P[a + 1], e2z = P[c + 2] - P[a + 2];
    const px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x;
    const det = e1x * px + e1y * py + e1z * pz;
    if (det > -1e-12 && det < 1e-12) continue;
    const inv = 1 / det;
    const tx = ox - P[a], ty = oy - P[a + 1], tz = oz - P[a + 2];
    const u = (tx * px + ty * py + tz * pz) * inv;
    if (u < 0 || u > 1) continue;
    const qx = ty * e1z - tz * e1y, qy = tz * e1x - tx * e1z, qz = tx * e1y - ty * e1x;
    const v = (dx * qx + dy * qy + dz * qz) * inv;
    if (v < 0 || u + v > 1) continue;
    if ((e2x * qx + e2y * qy + e2z * qz) * inv > 1e-9) count++;
  }
  return count;
}

const inside = (m, x, y, z) => RAYS.every((dir) => crossings(m, x, y, z, dir) % 2 === 1);

// True when some point just beneath `from`'s surface lies inside `into`. Samples
// are spread over the triangles of `from` that reach the region the two boxes
// share, so a small overlap between two large pieces is still looked at. The
// point must be inside `from` too: where `from` is thinner than INSIDE_STEP (a
// sliver beside a sharp edge), the point comes out of its far side into whatever
// it rests on, which is contact and not overlap (feedback #309).
function reachesInto(from, into, region) {
  const tri = newTriangle();
  const near = [];
  for (let t = 0, n = triangleCount(from); t < n; t++) {
    if (readTriangle(from, t, tri) && inRegion(tri, region)) near.push(t);
  }
  const step = Math.max(1, Math.floor(near.length / INSIDE_SAMPLES));
  for (let k = 0; k < near.length; k += step) {
    readTriangle(from, near[k], tri);
    const v = tri.v;
    const x = (v[0] + v[3] + v[6]) / 3 - tri.n[0] * INSIDE_STEP;
    const y = (v[1] + v[4] + v[7]) / 3 - tri.n[1] * INSIDE_STEP;
    const z = (v[2] + v[5] + v[8]) / 3 - tri.n[2] * INSIDE_STEP;
    if (x < into.box.min[0] || x > into.box.max[0] || y < into.box.min[1] || y > into.box.max[1] || z < into.box.min[2] || z > into.box.max[2]) continue;
    if (inside(into, x, y, z) && inside(from, x, y, z)) return true;
  }
  return false;
}

function overlapping(a, b) {
  const region = sharedRegion(a.box, b.box);
  return reachesInto(a, b, region) || reachesInto(b, a, region);
}

// pieces: [{ name, color, box, positions, indices, group? }] in export order, `box`
// null for a piece the bed layout leaves alone, `group` the piece's declared
// `export.group`. Returns the groups of two or more, as arrays of names in export
// order, ordered by their first piece.
export function printGroups(pieces) {
  const parent = pieces.map((_, i) => i);
  const find = (i) => { while (parent[i] !== i) i = parent[i] = parent[parent[i]]; return i; };
  const declared = (p) => p.box && p.group != null;
  const firstOf = new Map();
  pieces.forEach((p, i) => {
    if (!declared(p)) return;
    if (firstOf.has(p.group)) parent[i] = firstOf.get(p.group);
    else firstOf.set(p.group, i);
  });
  const eligible = (p) => p.box && p.color != null && p.group == null;
  const membersOf = (root) => pieces.filter((_, i) => find(i) === root);
  // Joining i's group to j's must not put two overlapping pieces in one group. Every
  // pair across the two is checked, the touching pair included.
  const clash = (i, j) => {
    const theirs = membersOf(find(j));
    return membersOf(find(i)).some((a) => theirs.some((b) => boxesNear(a.box, b.box) && overlapping(a, b)));
  };
  for (let i = 0; i < pieces.length; i++) {
    if (!eligible(pieces[i])) continue;
    for (let j = i + 1; j < pieces.length; j++) {
      const a = pieces[i], b = pieces[j];
      if (!eligible(b) || a.color === b.color || find(i) === find(j) || !boxesNear(a.box, b.box)) continue;
      if (touching(a, b) && !clash(i, j)) parent[Math.max(find(i), find(j))] = Math.min(find(i), find(j));
    }
  }
  const byRoot = new Map();
  pieces.forEach((p, i) => {
    const root = find(i);
    if (!byRoot.has(root)) byRoot.set(root, []);
    byRoot.get(root).push(p.name);
  });
  return [...byRoot.values()].filter((g) => g.length > 1);
}

const isWordChar = (c) => c !== undefined && /[A-Za-z0-9]/.test(c);

// What a slicer calls a group: the part of their names its pieces share, cut
// back to a whole word ("wingR_base" + "wingR_cream" → "wingR"), else the first
// piece's name.
export function groupName(names) {
  let prefix = names[0];
  for (const name of names) {
    let k = 0;
    while (k < prefix.length && k < name.length && prefix[k] === name[k]) k++;
    prefix = prefix.slice(0, k);
  }
  if (isWordChar(prefix.at(-1)) && names.some((name) => isWordChar(name[prefix.length]))) {
    prefix = prefix.replace(/[A-Za-z0-9]+$/, "");
  }
  prefix = prefix.replace(/[^A-Za-z0-9]+$/, "");
  return prefix.length >= 2 ? prefix : names[0];
}
