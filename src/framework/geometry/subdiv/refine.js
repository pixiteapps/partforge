// A subdivision mesh made finer near given places. subdivide splits every quad of the cage
// the same number of times; here a quad of the plan's level splits further only while its
// triangles' edges are longer than the caller wants there. Plain JavaScript, no kernel.
//
// Every vertex is still a Catmull-Clark limit point, the one uniform subdivision puts
// there, so it is a fixed weighted sum of the cage's points. refinePlan does all the
// topology once and leaves the arithmetic as flat lists of indices; applyRefined runs the
// lists for any pose of the same cage.
//
// The quads form a tree: the plan's top level, then four children to a split quad, in
// surface.js's order (child k is at corner k: corner, edge k's point, face point, edge
// k-1's point). Two quads that share an edge are at most one level apart, and a quad beside
// finer ones is triangulated through the points on its split sides, so there are no
// T-junctions. The control points a limit needs reach past the split quads, crease rules
// included; the tree opens those neighbours on demand, without putting them in the mesh.

import { hypot3 } from "../js-math.js";
import { limitPositions, planControls, SUBDIV_MAX_TRIANGLES } from "./surface.js";

// The deepest level a quad may split to, the plan's own levels counted.
export const MAX_REFINE_LEVEL = 8;
const SCALE_STEP = 1.25;

const NONE = 0xffffffff;
const BASE = 0, FACE = 1, EDGE = 2, VERTEX = 3;

const fail = (msg) => { throw new Error(`subdiv: ${msg}`); };
const grown = (array, size) => { const out = new array.constructor(size); out.set(array); return out; };

// The quad tree over the plan's top level, and the points on it.
//
// A half h = 4 * quad + k names a quad's edge k (from corner k to corner k + 1) and also
// its corner k. twin(h) is the same edge seen from the other quad.
//
// A point is one control point at one level: a base point (the plan's), the point a step
// adds for a face or an edge, or a vertex's point one level on (`next`). `root` is the
// point where that chain began, so it names the place on the surface; limits are kept
// there. A row is the list of points another is computed from, and its length says how:
//   4: their mean (a face or an edge);
//   9: v / 2 + Σ others / 16 (a vertex of valence 4);
//   2n + 1: the rule for valence n.
// A limit's row is always 9 long, since every added vertex has valence 4: the point, its
// four edge neighbours, then its four diagonal ones, weighted 16, 4, 1 over 36. The crease
// rules need no weights of their own; they repeat points in the same rows:
//   sharp edge [a, a, b, b]; vertex on two sharp edges [v, v v v v, a a b b];
//   corner [v × 9]; limit on a sharp edge [v, v v a b, a a b b].
function quadTree(plan, controls, limits) {
  const top = plan.levels[plan.level];
  const F0 = top.F, V0 = top.V;

  let quads = F0, quadRoom = 2 * F0 + 1024;
  let corner = new Uint32Array(4 * quadRoom), twins = new Uint32Array(4 * quadRoom).fill(NONE);
  let sharp = new Uint8Array(4 * quadRoom), edgePt = new Uint32Array(4 * quadRoom);
  let facePt = new Uint32Array(quadRoom), child = new Uint32Array(quadRoom), parent = new Uint32Array(quadRoom);
  let quadLevel = new Uint8Array(quadRoom);

  let points = V0, pointRoom = 2 * V0 + 4096;
  let kind = new Uint8Array(pointRoom), source = new Uint32Array(pointRoom), at = new Uint32Array(pointRoom);
  let next = new Uint32Array(pointRoom), root = new Uint32Array(pointRoom), pointLevel = new Uint8Array(pointRoom);
  // rowLength is 2n + 1 at a point of valence n: at most 4,001 for MAX_CAGE_FACES faces.
  let row = new Uint32Array(pointRoom), rowLength = new Uint16Array(pointRoom), limitRow = new Uint32Array(pointRoom);
  let control = new Float64Array(3 * pointRoom), limitAt = new Float64Array(3 * pointRoom);

  // Rows, one after another. 0 is never a row, so it can mean "not made yet".
  let rows = new Uint32Array(16 * V0 + 4096), rowsEnd = 1;

  corner.set(top.faceVerts);
  quadLevel.fill(plan.level, 0, F0);
  pointLevel.fill(plan.level, 0, V0);
  control.set(controls);
  limitAt.set(limits);
  for (let v = 0; v < V0; v++) root[v] = v;
  const firstHalf = new Uint32Array(top.E).fill(NONE);
  for (let h = 0; h < 4 * F0; h++) {
    const e = top.faceEdges[h];
    at[corner[h]] = h;
    if (top.sharp?.[e]) sharp[h] = 1;
    if (firstHalf[e] === NONE) firstHalf[e] = h;
    else { twins[h] = firstHalf[e]; twins[firstHalf[e]] = h; }
  }

  function addPoint(ofKind, from, level) {
    if (points === pointRoom) {
      pointRoom *= 2;
      kind = grown(kind, pointRoom); source = grown(source, pointRoom); at = grown(at, pointRoom);
      next = grown(next, pointRoom); root = grown(root, pointRoom); pointLevel = grown(pointLevel, pointRoom);
      row = grown(row, pointRoom); rowLength = grown(rowLength, pointRoom); limitRow = grown(limitRow, pointRoom);
      control = grown(control, 3 * pointRoom); limitAt = grown(limitAt, 3 * pointRoom);
    }
    const p = points++;
    kind[p] = ofKind; source[p] = from; pointLevel[p] = level;
    root[p] = ofKind === VERTEX ? root[from] : p;
    return p;
  }
  const facePoint = (q) => facePt[q] || (facePt[q] = addPoint(FACE, q, quadLevel[q] + 1));
  function nextPoint(p) {
    if (next[p]) return next[p];
    const made = addPoint(VERTEX, p, pointLevel[p] + 1);   // may replace `next`, so before it is written
    return (next[p] = made);
  }
  function edgePoint(h) {
    if (edgePt[h]) return edgePt[h];
    const t = twins[h];
    return (edgePt[h] = (t !== NONE && edgePt[t]) || addPoint(EDGE, h, quadLevel[h >> 2] + 1));
  }

  // The first of a quad's four children, made on the first call.
  function open(q) {
    if (child[q]) return child[q];
    if (quads + 4 > quadRoom) {
      const old = quadRoom;
      quadRoom *= 2;
      corner = grown(corner, 4 * quadRoom); twins = grown(twins, 4 * quadRoom).fill(NONE, 4 * old);
      sharp = grown(sharp, 4 * quadRoom); edgePt = grown(edgePt, 4 * quadRoom);
      facePt = grown(facePt, quadRoom); child = grown(child, quadRoom); parent = grown(parent, quadRoom);
      quadLevel = grown(quadLevel, quadRoom);
    }
    const first = quads;
    quads += 4;
    child[q] = first;
    const middle = facePoint(q);
    for (let k = 0; k < 4; k++) {
      const c = first + k, h = 4 * c, before = (k + 3) & 3;
      parent[c] = q;
      quadLevel[c] = quadLevel[q] + 1;
      corner[h] = nextPoint(corner[4 * q + k]); corner[h + 1] = edgePoint(4 * q + k);
      corner[h + 2] = middle; corner[h + 3] = edgePoint(4 * q + before);
      for (let i = 0; i < 4; i++) at[corner[h + i]] = h + i;
      sharp[h] = sharp[4 * q + k];
      sharp[h + 3] = sharp[4 * q + before];
      twins[h + 1] = 4 * (first + ((k + 1) & 3)) + 2;
      twins[h + 2] = 4 * (first + before) + 1;
      // Edge k's two halves, against the two children on its other side.
      const t = twins[4 * q + k], other = t === NONE ? 0 : child[t >> 2];
      if (!other) continue;
      const near = 4 * (other + ((t + 1) & 3)) + 3, far = 4 * (other + (t & 3));
      const ours = 4 * (first + ((k + 1) & 3)) + 3;
      twins[h] = near; twins[near] = h;
      twins[ours] = far; twins[far] = ours;
    }
    return first;
  }

  // Opens the other quad's parent when that quad is not there yet. Only a child's outer
  // edges (0 and 3) can be without a twin.
  function twin(h) {
    if (twins[h] === NONE) open(outerNeighbour(h >> 2, (h & 3) === 0 ? 0 : 3));
    return twins[h];
  }
  // The quad across the parent's edge that a child's outer edge (0 or 3) lies on.
  function outerNeighbour(q, edge) {
    const k = (q - F0) & 3;
    return twin(4 * parent[q] + (edge === 0 ? k : (k + 3) & 3)) >> 2;
  }

  function addRow(list) {
    if (rowsEnd + list.length > rows.length) rows = grown(rows, 2 * rows.length);
    const start = rowsEnd;
    for (let i = 0; i < list.length; i++) rows[rowsEnd++] = list[i];
    return start;
  }
  function controlRow(p) {
    const from = source[p];
    if (kind[p] === FACE) return [corner[4 * from], corner[4 * from + 1], corner[4 * from + 2], corner[4 * from + 3]];
    if (kind[p] === EDGE) {
      const a = corner[from], b = corner[(from & ~3) | ((from + 1) & 3)];
      return sharp[from] ? [a, a, b, b] : [a, b, facePoint(from >> 2), facePoint(twin(from) >> 2)];
    }
    // Once round the vertex: each quad gives the far end of one edge and its face point.
    // (twin may open quads, which moves at[from], so the start is kept.)
    const list = [from], creased = [], start = at[from];
    let h = start;
    do {
      const q = h >> 2, k = h & 3, end = corner[4 * q + ((k + 1) & 3)];
      list.push(end, facePoint(q));
      if (sharp[h]) creased.push(end);
      h = twin(4 * q + ((k + 3) & 3));
    } while (h !== start);
    if (creased.length < 2) return list;
    const [a, b] = creased.length === 2 ? creased : [from, from];
    return [from, from, from, from, from, a, a, b, b];
  }
  function limitPointRow(p) {
    const h = source[p];
    if (kind[p] === FACE) {
      const c = 4 * h;
      return [p, edgePoint(c), edgePoint(c + 1), edgePoint(c + 2), edgePoint(c + 3),
        nextPoint(corner[c]), nextPoint(corner[c + 1]), nextPoint(corner[c + 2]), nextPoint(corner[c + 3])];
    }
    const side = (g, by) => (g & ~3) | ((g + by) & 3);
    const a = nextPoint(corner[h]), b = nextPoint(corner[side(h, 1)]);
    if (sharp[h]) return [p, p, p, a, b, a, a, b, b];
    const t = twin(h);
    return [p, a, b, facePoint(h >> 2), facePoint(t >> 2),
      edgePoint(side(h, 1)), edgePoint(side(h, 3)), edgePoint(side(t, 1)), edgePoint(side(t, 3))];
  }

  function solveControl(p) {
    if (kind[p] === BASE || row[p]) return;
    const list = controlRow(p), n = list.length;
    row[p] = addRow(list);
    rowLength[p] = n;
    for (let i = 0; i < n; i++) solveControl(list[i]);
    for (let c = 0; c < 3; c++) {
      let sum = 0;
      for (let i = n === 4 ? 0 : 1; i < n; i++) sum += control[3 * list[i] + c];
      control[3 * p + c] = n === 4 ? sum * 0.25 : valenceRule((n - 1) / 2, control[3 * list[0] + c], sum);
    }
  }
  // The place's limit position is at 3 * the index returned, in limitAt.
  function solveLimit(point) {
    const p = root[point];
    if (kind[p] === BASE || limitRow[p]) return p;
    const list = limitPointRow(p);
    limitRow[p] = addRow(list);
    for (let i = 0; i < 9; i++) solveControl(list[i]);
    const x = (i, c) => control[3 * list[i] + c];
    for (let c = 0; c < 3; c++) {
      limitAt[3 * p + c] = (16 * x(0, c) + 4 * (x(1, c) + x(2, c) + x(3, c) + x(4, c)) + x(5, c) + x(6, c) + x(7, c) + x(8, c)) / 36;
    }
    return p;
  }

  return {
    F0, V0, open, twin, outerNeighbour, edgePoint, solveLimit,
    corner: (h) => corner[h],
    parent: (q) => parent[q],
    level: (q) => quadLevel[q],
    quadCount: () => quads,
    pointCount: () => points,
    limits: () => limitAt,
    distance: (a, b) => hypot3(limitAt[3 * a] - limitAt[3 * b], limitAt[3 * a + 1] - limitAt[3 * b + 1], limitAt[3 * a + 2] - limitAt[3 * b + 2]),
    rowsOf: () => ({ rows, row, rowLength, limitRow, pointLevel, kind }),
  };
}

// A vertex's next control point from its own (v) and the sum of its n edge neighbours and
// n face points: surface.js's rule.
const valenceRule = (n, v, sum) => ((n - 2) / n) * v + sum / (n * n);

// Which quads split: the smallest set where every quad's longest edge is within `scale`
// times the edge wanted there and neighbours are a level apart at most. The scale grows
// until the triangles fit. A mesh only gains triangles as quads split, so a scale is given
// up as soon as its count passes the limit. Places are asked for once: the answers and
// the tree outlast a scale.
function chooseSplits(tree, plan, wantEdge, maxTriangles) {
  const { F0, corner } = tree;
  let isSplit = new Uint8Array(F0), longest = new Float64Array(F0).fill(-1);
  let wanted = new Float64Array(F0), asked = new Uint8Array(F0);   // asked: 1 the corners, 2 the centre too
  let wantAt = new Float64Array(tree.pointCount()).fill(-1);
  const fit = (array, size, fill) => (size <= array.length ? array : grown(array, 2 * size).fill(fill, array.length));

  const ask = (x, y, z) => {
    const want = wantEdge(x, y, z);
    if (!(typeof want === "number" && want > 0)) fail(`wantEdge must return a positive number of mm or Infinity, got ${want}`);
    return want;
  };
  function askCorner(p) {
    wantAt = fit(wantAt, p + 1, -1);
    if (wantAt[p] < 0) { const at = tree.limits(); wantAt[p] = ask(at[3 * p], at[3 * p + 1], at[3 * p + 2]); }
    return wantAt[p];
  }
  // The longest edge the quad's triangles are expected to have. Its sides and its diagonal
  // are measured. Finer neighbours put points on its sides, and an edge from one of those
  // to a far corner is estimated as the mean of a side and a diagonal: a bound on a flat
  // quad, close on a curved one, where the side's point is not the middle of its chord.
  function measure(q, a, b, c, d) {
    const side = Math.max(tree.distance(a, b), tree.distance(b, c), tree.distance(c, d), tree.distance(d, a));
    const ac = tree.distance(a, c), bd = tree.distance(b, d);
    const diagonal = q < F0 ? (plan.indices[6 * q + 2] === c ? ac : bd) : Math.min(ac, bd);
    return Math.max(side, diagonal, (side + Math.max(ac, bd)) / 2);
  }
  let capped = 1;
  function tooLong(q, scale) {
    if (!longerThanWanted(q, scale)) return false;
    if (tree.level(q) < MAX_REFINE_LEVEL) return true;
    capped = Math.max(capped, longest[q] / wanted[q]);
    return false;
  }
  function longerThanWanted(q, scale) {
    if (asked[q] === 0) {
      const a = tree.solveLimit(corner(4 * q)), b = tree.solveLimit(corner(4 * q + 1));
      const c = tree.solveLimit(corner(4 * q + 2)), d = tree.solveLimit(corner(4 * q + 3));
      longest[q] = measure(q, a, b, c, d);
      wanted[q] = Math.min(askCorner(a), askCorner(b), askCorner(c), askCorner(d));
      asked[q] = 1;
    }
    if (longest[q] > wanted[q] * scale) return true;
    if (asked[q] === 2) return false;
    // The centre is asked for only when the corners leave it open. The corners' mean is
    // near enough: it is off the surface by less than the facet is.
    let x = 0, y = 0, z = 0;
    const at = tree.limits();
    for (let k = 0; k < 4; k++) {
      const p = 3 * tree.solveLimit(corner(4 * q + k));
      x += at[p]; y += at[p + 1]; z += at[p + 2];
    }
    wanted[q] = Math.min(wanted[q], ask(x / 4, y / 4, z / 4));
    asked[q] = 2;
    return longest[q] > wanted[q] * scale;
  }

  let triangles, queue;
  function split(q) {
    if (isSplit[q]) return;
    isSplit[q] = 1;
    if (q >= F0) for (const edge of [0, 3]) split(tree.outerNeighbour(q, edge));
    const first = tree.open(q), size = tree.quadCount();
    isSplit = fit(isSplit, size, 0); longest = fit(longest, size, -1);
    wanted = fit(wanted, size, 0); asked = fit(asked, size, 0);
    // Two triangles become eight; a side adds one to a coarser neighbour, or takes back the
    // one this quad had.
    triangles += 6;
    for (let k = 0; k < 4; k++) triangles += isSplit[tree.twin(4 * q + k) >> 2] ? -1 : 1;
    queue.push(first, first + 1, first + 2, first + 3);
  }

  for (let scale = 1; ; scale *= SCALE_STEP) {
    triangles = 2 * F0;
    capped = 1;
    queue = [];
    isSplit.fill(0);
    let fits = true;
    const visit = (q) => {
      if (!isSplit[q] && tooLong(q, scale)) split(q);
      fits = triangles === 2 * F0 || triangles <= maxTriangles;
    };
    for (let q = 0; q < F0 && fits; q++) visit(q);
    for (let i = 0; i < queue.length && fits; i++) visit(queue[i]);
    if (fits) return { isSplit, scale, capped, triangles };
  }
}

// The mesh of the chosen quads, in the plan's quad order. The plan's vertices keep their
// numbers; `added` lists the points of the others, which follow.
function triangulateTree(tree, plan, isSplit, triangles) {
  const { F0, V0 } = tree;
  const indices = new Uint32Array(3 * triangles), triFace = new Uint32Array(triangles), quads = new Uint8Array(triangles);
  const vertexOf = new Uint32Array(tree.pointCount()), added = [];
  const shift = 2 * plan.level;
  let end = 0, face = 0, level = plan.level;

  // A corner's place on the surface; `vertexOf` turns it into the mesh's number for it.
  function place(point) {
    const p = tree.solveLimit(point);
    if (p >= V0 && !vertexOf[p]) { vertexOf[p] = V0 + added.length; added.push(p); }
    return p;
  }
  const vertex = (p) => (p < V0 ? p : vertexOf[p]);
  function triangle(a, b, c) {
    triFace[end / 3] = face;
    indices[end++] = vertex(a); indices[end++] = vertex(b); indices[end++] = vertex(c);
  }
  // Along the shorter diagonal, ties to a-c, as subdivide splits a quad.
  function quad(a, b, c, d) {
    quads[end / 3] = 1;
    if (tree.distance(a, c) <= tree.distance(b, d)) { triangle(a, b, c); triangle(a, c, d); }
    else { triangle(a, b, d); triangle(b, c, d); }
  }
  function leaf(q) {
    let sides = 0;
    for (let k = 0; k < 4; k++) if (isSplit[tree.twin(4 * q + k) >> 2]) sides |= 1 << k;
    if (sides === 0 && q < F0) {
      for (let i = 0; i < 6; i++) indices[end + i] = plan.indices[6 * q + i];
      triFace[end / 3] = triFace[end / 3 + 1] = face;
      quads[end / 3] = 1;
      end += 6;
      return;
    }
    // Turned so that the split sides are 0; 0 and 1; 0 and 2; 0, 1 and 2; or all.
    let r = 0;
    const turned = () => ((sides >> r) | (sides << (4 - r))) & 15;
    while (![0, 1, 3, 5, 7, 15].includes(turned())) r++;
    const at = (k) => place(tree.corner(4 * q + ((k + r) & 3)));
    const mid = (k) => place(tree.edgePoint(4 * q + ((k + r) & 3)));
    const a = at(0), b = at(1), c = at(2), d = at(3);
    switch (turned()) {
      case 0: quad(a, b, c, d); break;
      case 1: { const m = mid(0); triangle(m, b, c); triangle(m, c, d); triangle(m, d, a); break; }
      case 3: { const m = mid(0), n = mid(1); triangle(m, b, n); triangle(n, c, d); triangle(m, n, d); triangle(a, m, d); break; }
      case 5: { const m = mid(0), n = mid(2); quad(a, m, n, d); quad(m, b, c, n); break; }
      case 7: { const m = mid(0), n = mid(1), o = mid(2); triangle(m, b, n); triangle(n, c, o); triangle(m, n, o); quad(a, m, o, d); break; }
      default: {
        const m = mid(0), n = mid(1), o = mid(2), p = mid(3);
        triangle(a, m, p); triangle(b, n, m); triangle(c, o, n); triangle(d, p, o); quad(m, n, o, p);
      }
    }
  }
  function walk(q) {
    if (!isSplit[q]) { level = Math.max(level, tree.level(q)); leaf(q); return; }
    const first = tree.open(q);
    for (let k = 0; k < 4; k++) walk(first + k);
  }
  for (let q = 0; q < F0; q++) { face = q >>> shift; walk(q); }
  return { indices, triFace, quads, added, level };
}

// The arithmetic for the added vertices, as flat lists. Control points are numbered with
// the plan's own first, then in the order they are to be computed: level by level, and in
// a level the faces, edges, vertices of valence 4, then the other vertices. Entries are
// offsets into a coordinate array (3 × the number).
//   sizes: [plan's control points, all control points, then each level's three counts]
//   means (4 to a point), regular (9 to a point), others (othersEnd: each one's end)
//   limits: 9 to an added vertex
function flatten(tree, added) {
  const { V0 } = tree, { rows, row, rowLength, limitRow, pointLevel, kind } = tree.rowsOf();
  const needed = new Uint8Array(tree.pointCount()), found = [];
  const need = (start, length) => {
    for (let i = start; i < start + length; i++) if (rows[i] >= V0 && !needed[rows[i]]) { needed[rows[i]] = 1; found.push(rows[i]); }
  };
  for (const p of added) need(limitRow[p], 9);
  for (let i = 0; i < found.length; i++) need(row[found[i]], rowLength[found[i]]);

  // Buckets of one level each, by kind of rule.
  const groups = Array.from({ length: 4 * (MAX_REFINE_LEVEL + 1) }, () => []);
  for (const p of found) groups[4 * pointLevel[p] + (kind[p] === FACE ? 0 : kind[p] === EDGE ? 1 : rowLength[p] === 9 ? 2 : 3)].push(p);
  const number = new Uint32Array(tree.pointCount());
  for (let v = 0; v < V0; v++) number[v] = v;
  let count = V0;
  for (const group of groups) for (const p of group) number[p] = count++;

  const ofRule = (rule) => groups.filter((_, i) => i % 4 === rule);
  const total = (lists, size) => lists.reduce((sum, list) => sum + list.reduce((n, p) => n + size(p), 0), 0);
  const sizes = [V0, count];
  const means = new Uint32Array(4 * (total(ofRule(0), () => 1) + total(ofRule(1), () => 1)));
  const regular = new Uint32Array(9 * total(ofRule(2), () => 1));
  const others = new Uint32Array(total(ofRule(3), (p) => rowLength[p])), othersEnd = [];
  const limits = new Uint32Array(9 * added.length);
  const copy = (to, end, start, length) => {
    for (let i = 0; i < length; i++) to[end + i] = 3 * number[rows[start + i]];
    return end + length;
  };
  let m = 0, r = 0, o = 0, l = 0;
  for (let g = 0; g < groups.length; g += 4) {
    const [faces, edges, vertices, odd] = groups.slice(g, g + 4);
    if (faces.length + edges.length + vertices.length + odd.length === 0) continue;
    sizes.push(faces.length + edges.length, vertices.length, odd.length);
    for (const p of faces) m = copy(means, m, row[p], 4);
    for (const p of edges) m = copy(means, m, row[p], 4);
    for (const p of vertices) r = copy(regular, r, row[p], 9);
    for (const p of odd) { o = copy(others, o, row[p], rowLength[p]); othersEnd.push(o); }
  }
  for (const p of added) l = copy(limits, l, limitRow[p], 9);
  return { sizes: Uint32Array.from(sizes), means, regular, others, othersEnd: Uint32Array.from(othersEnd), limits };
}

// The refined mesh for a plan (subdivPlan's), chosen at `points`, the cage's points in the
// plan's order. `wantEdge(x, y, z)` is the longest edge wanted at a place, in mm, Infinity
// for no wish. It is read at each quad's corners and centre and nowhere between, so it
// should grow with the distance from a narrow place rather than jump there. Each place is
// asked for once.
//
// Refined: { level (the finest reached), locals, vertexCount, indices, triFace, quads (1 at
// the first of the two triangles of a quad cut in two), triRegion?, regions?, creasePairs?,
// scale, capped }. Plain data, free of the plan's arrays. The plan's
// vertices come first, in the plan's order, and a quad that did not split keeps the plan's
// triangles, so with nothing wanted the mesh is applySubdivPlan's. `scale` is what the
// wanted edges were multiplied by to stay within maxTriangles, 1 when they fit; a plan
// already past the limit is left as it is. `capped` is how many times longer than wanted an
// edge still is where a quad may split no further (MAX_REFINE_LEVEL), 1 where none is.
export function refinePlan(plan, points, wantEdge, { maxTriangles = SUBDIV_MAX_TRIANGLES.print } = {}) {
  if (typeof maxTriangles !== "number" || !(maxTriangles > 0)) fail(`maxTriangles must be a positive number, got ${maxTriangles}`);
  const controls = planControls(plan, points, plan.level);
  const tree = quadTree(plan, controls, limitPositions(plan.levels[plan.level], controls));
  const { isSplit, scale, capped, triangles } = chooseSplits(tree, plan, wantEdge, maxTriangles);
  const { indices, triFace, quads, added, level } = triangulateTree(tree, plan, isSplit, triangles);
  const mesh = { level, locals: flatten(tree, added), vertexCount: tree.V0 + added.length, indices, triFace, quads, scale, capped };
  if (!plan.triRegion) return mesh;
  const partOf = new Uint32Array(plan.levels[0].F);
  plan.triFace.forEach((f, t) => { partOf[f] = plan.triRegion[t]; });
  return { ...mesh, triRegion: triFace.map((f) => partOf[f]), regions: plan.regions, creasePairs: plan.creasePairs.map((pair) => [...pair]) };
}

// The refined mesh's positions for `points`, any pose of the plan's cage: the arithmetic
// only. `scratch`, an object the caller keeps between calls, holds the working array; the
// positions returned are always new.
export function applyRefined(plan, refined, points, scratch = {}) {
  const { sizes, means, regular, others, othersEnd, limits } = refined.locals;
  const top = plan.levels[plan.level];
  if (sizes[0] !== top.V) fail("the refinement is not of this plan");
  const base = planControls(plan, points, plan.level);
  const out = limitPositions(top, base);
  if (limits.length === 0) return out;

  if (scratch.controls?.length !== 3 * sizes[1]) scratch.controls = new Float64Array(3 * sizes[1]);
  const x = scratch.controls;
  x.set(base);
  let to = base.length, m = 0, r = 0, o = 0, odd = 0;
  for (let s = 2; s < sizes.length; s += 3) {
    for (const end = m + 4 * sizes[s]; m < end; m += 4, to += 3) {
      const a = means[m], b = means[m + 1], c = means[m + 2], d = means[m + 3];
      x[to] = (x[a] + x[b] + x[c] + x[d]) * 0.25;
      x[to + 1] = (x[a + 1] + x[b + 1] + x[c + 1] + x[d + 1]) * 0.25;
      x[to + 2] = (x[a + 2] + x[b + 2] + x[c + 2] + x[d + 2]) * 0.25;
    }
    for (const end = r + 9 * sizes[s + 1]; r < end; r += 9, to += 3) {
      const v = regular[r], a = regular[r + 1], b = regular[r + 2], c = regular[r + 3], d = regular[r + 4];
      const e = regular[r + 5], f = regular[r + 6], g = regular[r + 7], h = regular[r + 8];
      x[to] = x[v] * 0.5 + (x[a] + x[b] + x[c] + x[d] + x[e] + x[f] + x[g] + x[h]) * 0.0625;
      x[to + 1] = x[v + 1] * 0.5 + (x[a + 1] + x[b + 1] + x[c + 1] + x[d + 1] + x[e + 1] + x[f + 1] + x[g + 1] + x[h + 1]) * 0.0625;
      x[to + 2] = x[v + 2] * 0.5 + (x[a + 2] + x[b + 2] + x[c + 2] + x[d + 2] + x[e + 2] + x[f + 2] + x[g + 2] + x[h + 2]) * 0.0625;
    }
    for (const last = odd + sizes[s + 2]; odd < last; odd++) {
      const v = others[o], end = othersEnd[odd], n = (end - o - 1) / 2;
      for (let c = 0; c < 3; c++, to++) {
        let sum = 0;
        for (let i = o + 1; i < end; i++) sum += x[others[i] + c];
        x[to] = valenceRule(n, x[v + c], sum);
      }
      o = end;
    }
  }

  const positions = new Float64Array(3 * refined.vertexCount);
  positions.set(out);
  for (let l = 0, p = out.length; l < limits.length; l += 9, p += 3) {
    const v = limits[l], a = limits[l + 1], b = limits[l + 2], c = limits[l + 3], d = limits[l + 4];
    const e = limits[l + 5], f = limits[l + 6], g = limits[l + 7], h = limits[l + 8];
    positions[p] = (16 * x[v] + 4 * (x[a] + x[b] + x[c] + x[d]) + x[e] + x[f] + x[g] + x[h]) / 36;
    positions[p + 1] = (16 * x[v + 1] + 4 * (x[a + 1] + x[b + 1] + x[c + 1] + x[d + 1]) + x[e + 1] + x[f + 1] + x[g + 1] + x[h + 1]) / 36;
    positions[p + 2] = (16 * x[v + 2] + 4 * (x[a + 2] + x[b + 2] + x[c + 2] + x[d + 2]) + x[e + 2] + x[f + 2] + x[g + 2] + x[h + 2]) / 36;
  }
  return positions;
}
