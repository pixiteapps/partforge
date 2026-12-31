// Where the strokes lie: each path laid on the smooth surface as a fine line, and how fine
// a mesh the lines ask for (docs/superpowers/specs/2026-12-30-surface-strokes-design.md,
// "How it is built", steps 1 and 2). How strongly each stroke reaches the mesh's vertices is
// stroke-weigh.js. Pure: no kernel, no DOM.
import { hypot3 } from "../js-math.js";
import { meshGrid } from "./mesh-grid.js";
import { alongSegment, blockEnd, blockStart, enclosing, lineBalls, segmentDistance2, sidewaysOf, strokeWidth, HOLDS_NOTHING } from "./stroke-weigh.js";

export { strokeWeights } from "./stroke-weigh.js";

// A line's points are an eighth of its width apart, at most MAX_STEP (mm). A very narrow or
// very long stroke stops at so many steps along its path, and across the body.
const STEPS_PER_WIDTH = 8, MAX_STEP = 0.5, STEPS_PER_PATH = 4000, STEPS_PER_BODY = 10_000;
const SAME_POINT = 1e-6;
// A line shorter than this (mm) is a point, and a loop holding less than this share of its
// length times its edge holds nothing.
const NO_LENGTH = 1e-3, NO_AREA = 0.01;

const CROSSES_GAP = "its path crosses a gap in the surface";
const ONE_POINT = "its path comes to a single point on the surface";
const CROSSES_ITSELF = "its outline crosses itself";
// The most of an outline's area that a loop the other way round may have, to be cut off as a
// slip of the pen.
const SLIP = 0.1;

const gap = (a, b) => hypot3(b.x - a.x, b.y - a.y, b.z - a.z);
const point = ([x, y, z]) => ({ x, y, z });

// A smooth curve through `through`, as points about `step` apart: a centripetal Catmull-Rom
// spline, which never loops or overshoots between uneven points. A closed one ends with its
// first point again. Two points give a straight line.
function curveThrough(through, closed, step) {
  const n = through.length, spans = closed ? n : n - 1, out = [];
  const beyond = (a, b) => ({ x: 2 * a.x - b.x, y: 2 * a.y - b.y, z: 2 * a.z - b.z });
  const at = (i) => closed ? through[(i + n) % n]
    : i < 0 ? beyond(through[0], through[1]) : i >= n ? beyond(through[n - 1], through[n - 2]) : through[i];
  for (let i = 0; i < spans; i++) {
    const [p0, p1, p2, p3] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    const t1 = Math.sqrt(gap(p0, p1)), t2 = t1 + Math.sqrt(gap(p1, p2)), t3 = t2 + Math.sqrt(gap(p2, p3));
    const steps = Math.max(1, Math.ceil(gap(p1, p2) / step));
    out.push(p1);
    for (let k = 1; k < steps; k++) {
      const t = t1 + ((t2 - t1) * k) / steps;
      const spline = (c) => {
        const a = (p0[c] * (t1 - t) + p1[c] * t) / t1, b = (p1[c] * (t2 - t) + p2[c] * (t - t1)) / (t2 - t1), d = (p2[c] * (t3 - t) + p3[c] * (t - t2)) / (t3 - t2);
        return (((a * (t2 - t) + b * t) / t2) * (t2 - t) + ((b * (t3 - t) + d * (t - t1)) / (t3 - t1)) * (t - t1)) / (t2 - t1);
      };
      out.push({ x: spline("x"), y: spline("y"), z: spline("z") });
    }
  }
  out.push(at(spans));
  return out;
}

// An open line of few points with one more, halfway along: where it is at full strength,
// whatever its fade. A line of more has one near enough.
const FEW_POINTS = 8;
function withMiddle(points) {
  if (points.length > FEW_POINTS) return points;
  const lengths = points.slice(1).map((p, i) => gap(points[i], p));
  let left = lengths.reduce((a, b) => a + b, 0) / 2, i = 0;
  while (i < lengths.length - 1 && left > lengths[i]) left -= lengths[i++];
  const a = points[i], b = points[i + 1], t = left / lengths[i];
  if (Math.min(left, lengths[i] - left) < SAME_POINT) return points;
  return [...points.slice(0, i + 1), { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y), z: a.z + t * (b.z - a.z) }, ...points.slice(i + 1)];
}

const withoutRepeats = (points, closed) => {
  const kept = [];
  for (const p of points) if (kept.length === 0 || !(gap(kept[kept.length - 1], p) < SAME_POINT)) kept.push(p);
  while (closed && kept.length > 1 && gap(kept[0], kept[kept.length - 1]) < SAME_POINT) kept.pop();
  return kept;
};

/**
 * Lays each stroke's path on a mesh of the smooth surface.
 * @param {{ positions: Float64Array, indices: Uint32Array }} mesh  closed, unmoved
 * @param {object[]} strokes  readStrokes' strokes
 * @returns {{ lines: (Float64Array | null)[], skipped: { name: string, reason: string }[] }}
 *   A line is its points, 3 numbers each; a panel's ends with its first point again. A
 *   stroke that cannot be laid has null, and an entry in `skipped`.
 */
export function layPaths(mesh, strokes) {
  const grid = meshGrid(mesh), skipped = [], joins = joinsOf(mesh, grid);
  let encloses = null;   // made for the first panel
  const lines = strokes.map((stroke) => {
    const laid = layPath(stroke);
    if (typeof laid !== "string") return laid;
    skipped.push({ name: stroke.name, reason: laid });
    return null;
  });
  return { lines, skipped };

  // The line, or the reason there is none.
  function layPath(stroke) {
    const { path, from } = stroke, closed = stroke.kind === "panel";
    const nearest = (p) => grid.nearest(p.x, p.y, p.z);
    const snap = from ? (p) => grid.drop([p.x, p.y, p.z], from) : nearest;
    const hits = path.map((p) => snap(point(p)));
    const missed = hits.indexOf(null);
    if (missed >= 0) return `point ${missed} misses the body${howFar(mesh, path[missed], from)}`;
    // The curve runs through the points as seen along `from`, where the coordinate along it
    // says nothing, or else through the points on the surface.
    const flat = ({ x, y, z }) => { const d = x * from[0] + y * from[1] + z * from[2]; return { x: x - d * from[0], y: y - d * from[1], z: z - d * from[2] }; };
    const through = withoutRepeats(from ? hits.map(flat) : hits, closed);
    if (closed && through.length < 3) return HOLDS_NOTHING;
    if (through.length < 2) return ONE_POINT;
    const length = through.reduce((sum, p, i) => sum + (i > 0 ? gap(through[i - 1], p) : 0), 0);
    const step = Math.max(Math.min(strokeWidth(stroke) / STEPS_PER_WIDTH, MAX_STEP), length / STEPS_PER_PATH, grid.size / STEPS_PER_BODY);

    const curve = curveThrough(through, closed, step), dropped = (closed ? curve : withMiddle(curve)).map(snap);
    if (dropped.includes(null)) return CROSSES_GAP;
    const straight = joins.joined(dropped, step);
    if (!straight) return CROSSES_GAP;
    const sideways = sidewaysOf(stroke);
    // A wobble that would leave the skin the path is on is not worth losing the stroke for. It
    // may do so in one place, or as a whole line, onto the far side of a slot: so each point
    // must be joined to the one before it, and to where it came from.
    const moved = sideways && shifted(straight, sideways);
    const stays = moved && straight.every((p, i) => joins.joined([p, moved[i]], step));
    const laid = (stays && joins.joined(moved, step)) || straight;
    const kept = withoutRepeats(laid, false), simple = closed ? withoutLoops(kept, grid, strokeWidth(stroke)) : kept;
    if (!simple) return CROSSES_ITSELF;
    const line = Float64Array.from(simple.flatMap(({ x, y, z }) => [x, y, z]));
    const { along, shadow } = extent(line);
    if (closed && !(hypot3(...shadow) > NO_AREA * strokeWidth(stroke) * along)) return HOLDS_NOTHING;
    if (!(along > NO_LENGTH)) return ONE_POINT;
    if (closed && !(encloses ??= enclosing(mesh, grid))(line)) return HOLDS_NOTHING;
    return line;
  }

  // Each point moved across the line, in the surface, by `sideways` of the length up to it.
  function shifted(points, sideways) {
    let s = 0;
    return points.map((p, i) => {
      if (i > 0) s += gap(points[i - 1], p);
      const a = points[Math.max(0, i - 1)], b = points[Math.min(points.length - 1, i + 1)], [nx, ny, nz] = grid.normal(p.tri);
      const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
      const x = ny * dz - nz * dy, y = nz * dx - nx * dz, z = nx * dy - ny * dx, l = hypot3(x, y, z);
      const by = l > 0 ? sideways(s) / l : 0;
      return grid.nearest(p.x + by * x, p.y + by * y, p.z + by * z, p.tri);
    });
  }
}

// " by 0.4 mm": how far off the body's outline, seen along `d`, the point p is. The outline
// is made of edges, so it is the distance to the nearest edge.
function howFar({ positions: P, indices: I }, p, d) {
  const flat = new Float64Array(P.length);   // each vertex seen from p, less its part along d
  for (let i = 0; i < P.length; i += 3) {
    const x = P[i] - p[0], y = P[i + 1] - p[1], z = P[i + 2] - p[2], k = x * d[0] + y * d[1] + z * d[2];
    flat[i] = x - k * d[0]; flat[i + 1] = y - k * d[1]; flat[i + 2] = z - k * d[2];
  }
  let best = Infinity;
  const edge = new Float64Array(6);
  for (let i = 0; i < I.length; i++) {
    const a = I[i], b = I[i % 3 === 2 ? i - 2 : i + 1];
    if (a > b) continue;   // the edge's other triangle has it
    for (let c = 0; c < 3; c++) { edge[c] = flat[3 * a + c]; edge[c + 3] = flat[3 * b + c]; }
    best = Math.min(best, segmentDistance2(edge, 0, alongSegment(edge, 0, 0, 0, 0), 0, 0, 0));
  }
  return best < Infinity ? ` by ${Number(Math.sqrt(best).toPrecision(2))} mm` : "";
}

// A closed line with every loop it makes by crossing itself cut off, the smaller part at each
// crossing, or null when that part is no slip: it is large, and goes round the other way, as
// in a figure of eight. A path that goes round twice loses one of its rounds.
function withoutLoops(line, grid, width) {
  const MOST_LOOPS = 100, whole = extent(line.flatMap(({ x, y, z }) => [x, y, z])).along;
  let points = line;
  for (let loops = 0; loops < MOST_LOOPS; loops++) {
    const crossing = firstCrossing(points, grid);
    if (!crossing) break;
    const { i, j, at } = crossing, loop = [at, ...points.slice(i + 1, j + 1), at], rest = [...points.slice(0, i + 1), at, ...points.slice(j + 1)];
    const [a, b] = [loop, rest].map((part) => extent(part.flatMap(({ x, y, z }) => [x, y, z])).shadow);
    const [one, two] = [hypot3(...a), hypot3(...b)], opposed = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] < 0;
    if (opposed && Math.min(one, two) > Math.max(SLIP * Math.max(one, two), NO_AREA * width * whole)) return null;
    points = withoutRepeats(one < two ? rest : loop, false);
    if (points.length < 4) break;
  }
  return points;
}

// The first segment i of a closed line that a later one, j, crosses on the same skin, and the
// point where: { i, j, at }, or null.
function firstCrossing(points, grid) {
  const line = Float64Array.from(points.flatMap(({ x, y, z }) => [x, y, z])), balls = lineBalls(line), blocks = balls.length / 4;
  for (let b = 0; b < blocks; b++) {
    const near = [];
    for (let c = b; c < blocks; c++) {
      if (hypot3(balls[4 * b] - balls[4 * c], balls[4 * b + 1] - balls[4 * c + 1], balls[4 * b + 2] - balls[4 * c + 2]) <= balls[4 * b + 3] + balls[4 * c + 3]) near.push(c);
    }
    for (let i = blockStart(b); i < blockEnd(line, b); i++) for (const c of near) for (let j = Math.max(i + 2, blockStart(c)); j < blockEnd(line, c); j++) {
      if (i === 0 && j === points.length - 2) continue;   // they meet where the line closes
      const at = crossingOf(points[i], points[i + 1], points[j], points[j + 1]);
      if (at) return { i, j, at };
    }
  }
  return null;

  function crossingOf(a, b, c, d) {
    const n = grid.normal(a.tri), m = grid.normal(c.tri);
    if (!(n[0] * m[0] + n[1] * m[1] + n[2] * m[2] > 0)) return null;
    // How far p is to the left of the way from o to q, seen along n, times that way's length.
    const left = (o, q, p) => {
      const ux = q.x - o.x, uy = q.y - o.y, uz = q.z - o.z, vx = p.x - o.x, vy = p.y - o.y, vz = p.z - o.z;
      return n[0] * (uy * vz - uz * vy) + n[1] * (uz * vx - ux * vz) + n[2] * (ux * vy - uy * vx);
    };
    const ca = left(c, d, a), cb = left(c, d, b), ac = left(a, b, c), ad = left(a, b, d);
    if (ca >= 0 === cb >= 0 || ac >= 0 === ad >= 0) return null;
    const between = (p, q, t) => ({ x: p.x + t * (q.x - p.x), y: p.y + t * (q.y - p.y), z: p.z + t * (q.z - p.z) });
    const on = between(a, b, ca / (ca - cb)), off = gap(on, between(c, d, ac / (ac - ad)));
    return off <= gap(a, b) + gap(c, d) ? grid.nearest(on.x, on.y, on.z, a.tri) : null;
  }
}

// A line's length, and the shadow of a closed one: a vector as long as its area on the plane
// that shows the most of it, along the side it goes round to the left.
function extent(line) {
  let along = 0, x = 0, y = 0, z = 0;
  for (let i = 3; i < line.length; i += 3) {
    const ax = line[i - 3] - line[0], ay = line[i - 2] - line[1], az = line[i - 1] - line[2];
    const bx = line[i] - line[0], by = line[i + 1] - line[1], bz = line[i + 2] - line[2];
    along += hypot3(bx - ax, by - ay, bz - az);
    x += ay * bz - az * by; y += az * bx - ax * bz; z += ax * by - ay * bx;
  }
  return { along, shadow: [x / 2, y / 2, z / 2] };
}

// Joining neighbouring points of a line across the surface.
function joinsOf({ positions: P, indices: I }, grid) {
  const MOST_HALVINGS = 24;
  const start = new Uint32Array(P.length / 3 + 1), around = new Uint32Array(I.length);   // each vertex's triangles
  for (const v of I) start[v + 1]++;
  for (let v = 1; v < start.length; v++) start[v] += start[v - 1];
  const fill = start.slice();
  for (let i = 0; i < I.length; i++) around[fill[I[i]]++] = (i / 3) | 0;

  // Is b's triangle reached from a's without leaving the skin around the two?
  function touching(a, b) {
    if (a.tri === b.tri) return true;
    const reach = 2 * gap(a, b), seen = new Set([a.tri]);
    const near = (v) => hypot3(P[3 * v] - a.x, P[3 * v + 1] - a.y, P[3 * v + 2] - a.z) <= reach;
    for (const t of seen) {   // a Set is walked in the order it grows
      for (let c = 0; c < 3; c++) {
        const v = I[3 * t + c];
        if (t !== a.tri && !near(v)) continue;
        for (let k = start[v]; k < start[v + 1]; k++) {
          if (around[k] === b.tri) return true;
          seen.add(around[k]);
        }
      }
    }
    return false;
  }

  // Adds the points from a (already in `out`) to b, no more than `step` apart. The surface
  // point nearest the middle of a and b is between them, unless there is a gap there: then
  // it is a or b's own side again, and the way does not get shorter.
  function join(a, b, step, out, halvings = 0) {
    const apart = gap(a, b);
    if (apart <= step) {
      if (!touching(a, b)) return false;
      out.push(b);
      return true;
    }
    if (halvings === MOST_HALVINGS) return false;
    const m = grid.nearest((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2);
    return join(a, m, step, out, halvings + 1) && join(m, b, step, out, halvings + 1);
  }
  function joined(points, step) {
    const out = [points[0]];
    for (let i = 1; i < points.length; i++) if (!join(points[i - 1], points[i], step, out)) return null;
    return out;
  }

  return { joined };
}

// The mesh's edges, as shares of a stroke's full width. A share is of a quad's side, and
// refinePlan counts its diagonal. A fold's cut is the narrowest thing drawn, so folds ask
// for more. Quads halve, so a side is anything from half of its share up to all of it, and at
// print a fold's is small enough for the longest to draw a clean edge (turnDiagonals does the
// rest). Print's shares give every kind the QUADS_ACROSS its profile needs, and where
// preview's do not, strokeWeights draws the stroke a little wider.
const EDGE_SHARE = { print: { soft: 1 / 4, fold: 1 / 8, panel: 1 / 4 }, preview: { soft: 1 / 3, fold: 1 / 5, panel: 1 / 3 } };

/**
 * The longest edge wanted at a place, for refinePlan: a share of the narrowest width there,
 * growing by a mm a mm away from each stroke. refinePlan asks at a quad's corners and
 * centre only, none of them more than half the quad's longest edge from a line that
 * crosses it. So a crossed quad splits while its longest edge is over the stroke's width,
 * and from there on one of the five places is inside the stroke.
 * @param {(Float64Array | null)[]} lines
 * @param {object[]} strokes
 * @param {"preview" | "print"} tier
 * @returns {(x: number, y: number, z: number) => number} mm; Infinity with no lines
 */
export function wantEdgeFor(lines, strokes, tier) {
  // Every block of every line, as [x, y, z, radius], with its stroke's edge and half width.
  const balls = [], owner = [];
  lines.forEach((line, s) => {
    if (!line) return;
    const width = strokeWidth(strokes[s]), edge = Math.SQRT2 * EDGE_SHARE[tier][strokes[s].kind] * width, own = lineBalls(line);
    for (let b = 0; 4 * b < own.length; b++) {
      owner.push({ line, first: blockStart(b), end: blockEnd(line, b), edge, half: width / 2 });
      for (let c = 0; c < 4; c++) balls.push(own[4 * b + c]);
    }
  });
  if (owner.length === 0) return () => Infinity;

  // The blocks in a tree of boxes. Node n has 8 numbers from 8n: its box, low then high, and
  // the least edge and greatest half width in it; and 2 from 2n: its second child, the first
  // being n + 1, or for a leaf the complement of its first block in `order`, and that list's end.
  const LEAF = 4, boxes = [], nodes = [], order = [];
  grow(owner.map((_, b) => b));
  const box = Float64Array.from(boxes), node = Int32Array.from(nodes);
  // The least any block in node n can want within `reach` of a place.
  function least(n, x, y, z, reach) {
    const o = 8 * n;
    const dx = x < box[o] ? box[o] - x : x > box[o + 3] ? x - box[o + 3] : 0, dy = y < box[o + 1] ? box[o + 1] - y : y > box[o + 4] ? y - box[o + 4] : 0, dz = z < box[o + 2] ? box[o + 2] - z : z > box[o + 5] ? z - box[o + 5] : 0;
    const away = Math.sqrt(dx * dx + dy * dy + dz * dz) - box[o + 7] - reach;
    return away > 0 ? box[o + 6] + away : box[o + 6];
  }
  function grow(blocks) {
    const n = nodes.length / 2, lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity], from = [...lo], to = [...hi];
    let edge = Infinity, half = 0;
    for (const b of blocks) {
      const r = balls[4 * b + 3];
      for (let c = 0; c < 3; c++) {
        const at = balls[4 * b + c];
        lo[c] = Math.min(lo[c], at - r); hi[c] = Math.max(hi[c], at + r);
        from[c] = Math.min(from[c], at); to[c] = Math.max(to[c], at);
      }
      edge = Math.min(edge, owner[b].edge); half = Math.max(half, owner[b].half);
    }
    boxes.push(...lo, ...hi, edge, half); nodes.push(0, 0);
    const size = from.map((at, c) => to[c] - at), axis = size.indexOf(Math.max(...size)), middle = from[axis] + size[axis] / 2;
    const below = blocks.length > LEAF ? blocks.filter((b) => balls[4 * b + axis] < middle) : [];
    if (below.length === 0) {   // few, or all in one place
      nodes[2 * n] = ~order.length;
      for (const b of blocks) order.push(b);
      nodes[2 * n + 1] = order.length;
      return;
    }
    grow(below);
    nodes[2 * n] = nodes.length / 2;
    grow(blocks.filter((b) => !(balls[4 * b + axis] < middle)));
  }

  let last = 0, want = Infinity, best = 0;   // the block that decided the place before is likely near the next
  function ask(b, x, y, z) {
    const { line, first, end, edge, half } = owner[b];
    if (edge >= want) return;
    // Within `within` of the line, this stroke wants less than the ones before.
    let within = want - edge + half;
    const cx = x - balls[4 * b], cy = y - balls[4 * b + 1], cz = z - balls[4 * b + 2], far = within + balls[4 * b + 3];
    if (cx * cx + cy * cy + cz * cz >= far * far) return;
    for (let i = first; i < end; i++) within = Math.min(within, Math.sqrt(segmentDistance2(line, i, alongSegment(line, i, x, y, z), x, y, z)));
    const wanted = edge + Math.max(0, within - half);
    if (wanted < want) { want = wanted; best = b; }
  }
  function look(n, x, y, z) {
    const second = node[2 * n];
    if (second < 0) {
      for (let i = ~second; i < node[2 * n + 1]; i++) ask(order[i], x, y, z);
      return;
    }
    const a = least(n + 1, x, y, z, 0), b = least(second, x, y, z, 0), firstNear = a <= b;
    if ((firstNear ? a : b) < want) look(firstNear ? n + 1 : second, x, y, z);
    if ((firstNear ? b : a) < want) look(firstNear ? second : n + 1, x, y, z);
  }

  // Most places are asked about near others, so space is also in cells, each with the blocks
  // that can decide a place in it, worked out when it is asked about a second time, or null
  // when they are so many that the tree is quicker.
  const ONCE = [], CELLS_ACROSS = 64, CROWD = 48, SPREAD = 2 ** 17, cells = new Map();
  const size = Math.max(hypot3(box[3] - box[0], box[4] - box[1], box[5] - box[2]) / CELLS_ACROSS, 1), reach = (size * Math.sqrt(3)) / 2;
  function candidates(ix, iy, iz) {
    const x = box[0] + (ix + 0.5) * size, y = box[1] + (iy + 0.5) * size, z = box[2] + (iz + 0.5) * size, list = [];
    want = Infinity;
    look(0, x, y, z);
    // No place wants more than the middle does by more than its distance from there.
    const most = want + reach, stack = [0];
    while (stack.length > 0) {
      const n = stack.pop(), second = node[2 * n];
      if (least(n, x, y, z, reach) > most) continue;
      if (second >= 0) { stack.push(second, n + 1); continue; }
      for (let i = ~second; i < node[2 * n + 1]; i++) {
        const b = order[i], { edge, half } = owner[b];
        if (edge + Math.max(0, hypot3(x - balls[4 * b], y - balls[4 * b + 1], z - balls[4 * b + 2]) - balls[4 * b + 3] - reach - half) > most) continue;
        if (list.length === CROWD) return null;
        list.push(b);
      }
    }
    return list;
  }

  return (x, y, z) => {
    const ix = Math.floor((x - box[0]) / size), iy = Math.floor((y - box[1]) / size), iz = Math.floor((z - box[2]) / size), key = (ix * SPREAD + iy) * SPREAD + iz;
    let list = cells.get(key);
    if (list === undefined) cells.set(key, ONCE);
    else if (list === ONCE) cells.set(key, list = candidates(ix, iy, iz));
    want = Infinity;
    ask(last, x, y, z);
    if (list && list !== ONCE) for (let i = 0; i < list.length; i++) ask(list[i], x, y, z);
    else look(0, x, y, z);
    last = best;
    return want;
  };
}
