// How strongly each stroke reaches each vertex of the refined, unmoved mesh, whatever its
// depth: the Weights stroke-move.js takes (docs/superpowers/specs/2026-12-30-surface-strokes-design.md,
// "How it is built", step 3). Pure: no kernel, no DOM.
//
// A weight is a profile of the straight distance to the stroke's line, so it changes
// smoothly whatever the triangles are. Which vertices are asked is found by walking the
// mesh's edges out from the line, and the way walked takes over where it is much longer
// than the straight one: on the next finger, or the far side of a thin web.
import { hypot3 } from "../js-math.js";
import { meshGrid } from "./mesh-grid.js";
import { SOFT, FOLD, PANEL } from "./stroke-move.js";

const KIND = { soft: SOFT, fold: FOLD, panel: PANEL };
// A stroke's full width is kept between these (mm), so no width over- or underflows.
const WIDTHS = [1e-6, 1e6];
// The way walked over the straight distance: up to the first the straight one counts, from
// the second on the way walked, and between them a blend. A walk along edges is up to 1.41
// times the way across the surface, and a wide stroke on a finger reaches round it, where the
// way across is 1.2 times the straight distance. The two are far apart so that a wide stroke
// that goes round a thin rim fades there, with no step.
const DETOUR = [1.6, 4];
const LEAST_WEIGHT = 1e-4;
/** Why a panel is skipped whose outline has no inside. */
export const HOLDS_NOTHING = "its path encloses none of the surface";
// A line that fades towards its ends is strong only near its middle. When it is shorter than it
// is wide, the middle may lie between vertices: it is left out when its fade and its profile leave
// every vertex less than this. One a quarter as long as it is wide keeps more wherever it lies. How
// much a coarse mesh widens and flattens a stroke is not counted: that alone never leaves it out
// before it moves nothing.
const LEAST_PEAK = 0.25;
/** Why a line is left out that would show without its fade. */
export const FADES_OUT = "it is too short for its fade to show";
/** Why any other stroke is left out that moves no vertex: the mesh is too coarse for it. */
export const MOVES_NOTHING = "it is too small for the mesh to show";
const BLOCK = 8;                      // segments of a line checked as one ball

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const smoothstep = (t) => { const u = clamp(t, 0, 1); return u * u * (3 - 2 * u); };

/** The width (mm) a stroke is drawn and refined for. A panel's is its two edges' worth, along its outline. */
export const strokeWidth = ({ width, edge }) => clamp(width ?? 2 * edge, ...WIDTHS);

// --- Profiles -------------------------------------------------------------------------

// Across a fold, x from 0 at the line to 1 at half its width: the cut, (1 - x²) to the
// power 5, and the skin raised beside it.
const RIM_FROM = 0.35;
const cutAt = (x) => { const u = 1 - x * x, u2 = u * u; return u2 * u2 * u; };
// The bump leans towards the line, peaking at x = 0.61, so that its outer slope is gentle.
const rimAt = (x) => { const t = (x - RIM_FROM) / (1 - RIM_FROM), u = 1 - t; return t > 0 ? (t * t * u * u * u) / 0.03456 : 0; };
const softAt = (x) => { const u = 1 - x * x; return u * u; };

// --- Wobble ---------------------------------------------------------------------------

// The most each noise does at wobble 1: a share of the depth, of the width, and of the
// width sideways. Its bumps are about WAVE widths long.
const WOBBLE = { depth: 0.3, width: 0.2, sideways: 0.35 }, WAVE = 1.3;

// A path as seen along `from`, where the coordinate that way says nothing. Along an axis that
// is exact. Along a slanted `from` two points that are one place to the eye come out a rounding
// error apart, so they are put on a grid: only a coordinate within such an error of the middle
// between two of the grid's lines can still go to one or the other.
const GRID = 1e-6;   // mm
function seenAlong(path, [dx, dy, dz]) {
  const onAxis = Math.abs(dx) + Math.abs(dy) + Math.abs(dz) === 1;
  return path.map(([x, y, z]) => {
    if (onAxis) return [dx ? 0 : x, dy ? 0 : y, dz ? 0 : z];
    const d = x * dx + y * dy + z * dz;
    return [x - d * dx, y - d * dy, z - d * dz].map((c) => Math.round(c / GRID) + 0);   // + 0 turns -0 into 0
  });
}
// FNV-1a over the bits of the path's numbers, then an avalanche so near seeds differ.
function pathSeed({ path, from }) {
  if (from) path = seenAlong(path, from);
  let seed = 0x811c9dc5;
  for (const bits of new Uint32Array(Float64Array.from(path.flat()).buffer)) seed = Math.imul(seed ^ bits, 0x01000193);
  return seed;
}
function hashed(seed, i) {
  let x = Math.imul(seed ^ i, 0x9e3779b1);
  x = Math.imul(x ^ (x >>> 16), 0x85ebca6b);
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35);
  return ((x ^ (x >>> 16)) >>> 0) / 0xffffffff;
}
// Smooth noise from -1 to 1 along a line, `at` in bumps.
function noise(seed, at) {
  const i = Math.floor(at), a = hashed(seed, i), b = hashed(seed, i + 1);
  return 2 * (a + (b - a) * smoothstep(at - i)) - 1;
}
const wobbleSeed = (stroke, which) => Math.imul(pathSeed(stroke) + which, 0x9e3779b1);

/** How far (mm) wobble moves a stroke's line sideways, as a function of the length along it; null for none. */
export function sidewaysOf(stroke) {
  if (!(stroke.wobble > 0)) return null;
  const width = strokeWidth(stroke), seed = wobbleSeed(stroke, 1);
  return (s) => WOBBLE.sideways * width * stroke.wobble * noise(seed, s / (WAVE * width));
}

// --- Lines ----------------------------------------------------------------------------

/** A line's points as blocks of BLOCK segments with a ball round each: [x, y, z, radius] a block. */
export function lineBalls(line) {
  const segments = line.length / 3 - 1, balls = new Float64Array(4 * Math.ceil(segments / BLOCK));
  for (let b = 0; 4 * b < balls.length; b++) {
    const first = b * BLOCK, last = Math.min(segments, first + BLOCK), m = 3 * ((first + last) >> 1);
    let r = 0;
    for (let i = first; i <= last; i++) r = Math.max(r, hypot3(line[3 * i] - line[m], line[3 * i + 1] - line[m + 1], line[3 * i + 2] - line[m + 2]));
    balls.set([line[m], line[m + 1], line[m + 2], r], 4 * b);
  }
  return balls;
}

/** The place on segment i of a line nearest to (x, y, z), 0 to 1. */
export function alongSegment(line, i, x, y, z) {
  const a = 3 * i, dx = line[a + 3] - line[a], dy = line[a + 4] - line[a + 1], dz = line[a + 5] - line[a + 2];
  const t = ((x - line[a]) * dx + (y - line[a + 1]) * dy + (z - line[a + 2]) * dz) / (dx * dx + dy * dy + dz * dz);
  return t > 0 ? (t < 1 ? t : 1) : 0;   // 0 for a segment with no length too
}
/** The squared distance from (x, y, z) to the place `t` along segment i. */
export function segmentDistance2(line, i, t, x, y, z) {
  const a = 3 * i;
  const ex = x - line[a] - t * (line[a + 3] - line[a]), ey = y - line[a + 1] - t * (line[a + 4] - line[a + 1]), ez = z - line[a + 2] - t * (line[a + 5] - line[a + 2]);
  return ex * ex + ey * ey + ez * ez;
}
/** The segments of block b: [first, end). */
export const blockEnd = (line, b) => Math.min(line.length / 3 - 1, (b + 1) * BLOCK);
export const blockStart = (b) => b * BLOCK;

// A line laid on a coarser mesh, moved onto this one: { points, tris }, with no segment of
// no length. The coarse mesh's facets are up to 0.2 mm off the surface, a good part of a
// narrow fold's half width. With `joined`, points are added until the triangles of any two
// neighbours share a corner, so that every triangle the line crosses is one of `tris` or
// round a corner of one.
function ontoMesh(line, grid, indices, joined = false) {
  const points = [], tris = [], MOST_HALVINGS = 12;
  const add = (hit) => {
    const n = points.length;
    if (n > 0 && hypot3(hit.x - points[n - 3], hit.y - points[n - 2], hit.z - points[n - 1]) < 1e-9) return;
    points.push(hit.x, hit.y, hit.z);
    tris.push(hit.tri);
  };
  const share = (s, t) => {
    for (let i = 3 * s; i < 3 * s + 3; i++) for (let j = 3 * t; j < 3 * t + 3; j++) if (indices[i] === indices[j]) return true;
    return false;
  };
  const join = (a, b, halvings) => {
    if (halvings === MOST_HALVINGS || share(a.tri, b.tri)) return;
    const m = grid.nearest((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2, a.tri);
    join(a, m, halvings + 1);
    add(m);
    join(m, b, halvings + 1);
  };
  let last = null;
  for (let i = 0; i < line.length; i += 3) {
    const hit = grid.nearest(line[i], line[i + 1], line[i + 2], last ? last.tri : -1);
    if (joined && last) join(last, hit, 0);
    add(last = hit);
  }
  return { points: Float64Array.from(points), tris };
}

// --- The walk -------------------------------------------------------------------------

/**
 * Walks a mesh out from lines. `walk(line, tris, reach)` visits every vertex within `reach`
 * of the line, straight and on foot, and the corners of `tris`. Then, for i < walker.count
 * and v = walker.found[i]: `segment[v]` and `along[v]` are the nearest place on the line, and
 * `away(v)` how far it is: straight, or by the way walked where that is much longer.
 */
function meshWalker({ positions: P, indices: I }) {
  const V = P.length / 3;
  // Each vertex's neighbours. Every edge of a closed mesh runs both ways, so the next
  // corner of each triangle gives each neighbour once.
  const first = new Uint32Array(V + 1), next = new Uint32Array(I.length);
  for (let i = 0; i < I.length; i++) first[I[i] + 1]++;
  for (let v = 0; v < V; v++) first[v + 1] += first[v];
  const fill = first.slice();
  for (let i = 0; i < I.length; i++) next[fill[I[i]]++] = I[i % 3 === 2 ? i - 2 : i + 1];

  const stamp = new Uint32Array(V), queued = new Uint8Array(V);
  const segment = new Uint32Array(V), along = new Float64Array(V), distance = new Float64Array(V), walked = new Float64Array(V);
  const found = new Uint32Array(V), queue = new Uint32Array(V + 1);
  let walks = 0, line, balls, slack = 0;
  const walker = { first, next, found, count: 0, segment, along, away, measure, walk, skin };

  // Each vertex's share of the surface: a third of the triangles round it. Only panels ask.
  let shares = null;
  function skin() {
    if (shares) return shares;
    shares = new Float64Array(V);
    for (let i = 0; i < I.length; i += 3) {
      const a = 3 * I[i], b = 3 * I[i + 1], c = 3 * I[i + 2];
      const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2];
      const vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
      const area = hypot3(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 6;
      for (let k = 0; k < 3; k++) shares[I[i + k]] += area;
    }
    return shares;
  }

  function away(v) {
    const straight = distance[v], foot = walked[v] - slack, [from, to] = DETOUR;
    if (foot <= from * straight) return straight;
    return foot >= to * straight ? foot : straight + ((foot - from * straight) * (to - 1)) / (to - from);
  }

  // The nearest place on the line. `hint`, a segment near the answer, only saves work.
  function measure(v, hint) {
    const x = P[3 * v], y = P[3 * v + 1], z = P[3 * v + 2];
    let i = hint, t = alongSegment(line, i, x, y, z), d2 = segmentDistance2(line, i, t, x, y, z), d = Math.sqrt(d2);
    for (let b = 0; 4 * b < balls.length; b++) {
      const cx = x - balls[4 * b], cy = y - balls[4 * b + 1], cz = z - balls[4 * b + 2], within = d + balls[4 * b + 3];
      if (cx * cx + cy * cy + cz * cz > within * within) continue;
      for (let s = blockStart(b), e = blockEnd(line, b); s < e; s++) {
        const u = alongSegment(line, s, x, y, z), e2 = segmentDistance2(line, s, u, x, y, z);
        if (e2 < d2 || (e2 === d2 && s < i)) { d2 = e2; i = s; t = u; }
      }
      d = Math.sqrt(d2);
    }
    stamp[v] = walks;
    segment[v] = i; along[v] = t; distance[v] = d;
    found[walker.count++] = v;
  }

  function walk(points, tris, reach) {
    walks++;
    line = points; balls = lineBalls(points); slack = 0;
    walker.count = 0;
    let head = 0, tail = 0;
    const push = (v) => { if (!queued[v]) { queued[v] = 1; queue[tail] = v; tail = tail === V ? 0 : tail + 1; } };
    const last = points.length / 3 - 2;
    for (let i = 0; i < tris.length; i++) {
      for (let c = 0; c < 3; c++) {
        const v = I[3 * tris[i] + c], w = I[3 * tris[i] + (c + 1) % 3];
        // The walk starts at corners, up to an edge off the straight way to a near vertex.
        slack = Math.max(slack, hypot3(P[3 * w] - P[3 * v], P[3 * w + 1] - P[3 * v + 1], P[3 * w + 2] - P[3 * v + 2]));
        if (stamp[v] === walks) continue;
        measure(v, Math.min(i, last));
        walked[v] = distance[v];
        push(v);
      }
    }
    while (head !== tail) {
      const v = queue[head];
      head = head === V ? 0 : head + 1;
      queued[v] = 0;
      if (!(away(v) < reach)) continue;
      for (let k = first[v]; k < first[v + 1]; k++) {
        const w = next[k], step = hypot3(P[3 * w] - P[3 * v], P[3 * w + 1] - P[3 * v + 1], P[3 * w + 2] - P[3 * v + 2]), way = walked[v] + step;
        if (stamp[w] !== walks) {
          measure(w, segment[v]);
          walked[w] = way;
          push(w);
        } else if (way < walked[w] - 0.05 * step) {   // not for less: each gain is walked on again
          walked[w] = way;
          push(w);
        }
      }
    }
  }
  return walker;
}

// --- Panels ---------------------------------------------------------------------------

// The vertices on the side of a closed line with less skin, or null when the two sides are
// one skin, as across a loop round a ring's tube. `points` and `tris` are ontoMesh's, joined.
//
// Both sides are grown over the mesh from the vertices right beside the line, whose side is
// plain to see, so nothing farther off is ever judged by where it lies: behind a thin rim a
// place may look to be on either side.
function panelInside({ positions: P, indices: I }, walker, points, tris, grid) {
  const { first, next, found, segment, along } = walker;
  const segments = points.length / 3 - 1, across = new Float64Array(3 * segments), normals = new Float64Array(3 * segments);
  // Across each segment, in the surface: its left, seen from outside.
  for (let i = 0; i < segments; i++) {
    const a = 3 * i, b = a + 3, n = grid.normal(tris[i]), m = grid.normal(tris[i + 1]);
    const nx = n[0] + m[0], ny = n[1] + m[1], nz = n[2] + m[2], l = hypot3(nx, ny, nz);
    const dx = points[b] - points[a], dy = points[b + 1] - points[a + 1], dz = points[b + 2] - points[a + 2];
    const x = ny * dz - nz * dy, y = nz * dx - nx * dz, z = nx * dy - ny * dx, w = hypot3(x, y, z);
    if (l > 0) normals.set([nx / l, ny / l, nz / l], a);
    if (w > 0) across.set([x / w, y / w, z / w], a);
  }
  // How far v is off the line to its left, and out of the surface there. At a corner of the
  // line both its segments decide.
  let left = 0, out = 0;
  const look = (v) => {
    const i = segment[v], t = along[v], a = 3 * i, b = 3 * (t === 0 ? (i + segments - 1) % segments : t === 1 ? (i + 1) % segments : i);
    const x = P[3 * v] - points[a] - t * (points[a + 3] - points[a]), y = P[3 * v + 1] - points[a + 1] - t * (points[a + 4] - points[a + 1]), z = P[3 * v + 2] - points[a + 2] - t * (points[a + 5] - points[a + 2]);
    left = x * (across[a] + across[b]) + y * (across[a + 1] + across[b + 1]) + z * (across[a + 2] + across[b + 2]);
    out = Math.abs(x * normals[a] + y * normals[a + 1] + z * normals[a + 2]) / hypot3(x, y, z);   // NaN on the line: not out
  };

  // claimed: 0 for not yet, else the side + 1, + 2 more for a vertex a side has grown to.
  const skin = walker.skin(), claimed = new Uint8Array(P.length / 3);
  const sides = [0, 1].map(() => ({ skin: 0, list: [], at: 0 }));
  const claim = (v, s, grown) => { claimed[v] = s + grown; sides[s].list.push(v); sides[s].skin += skin[v]; };
  // The line can clip a triangle's corner between two of its points, so the triangles they
  // lie on are not all it crosses; with their neighbours they are.
  const OUT = 0.7;   // farther round an edge than this, a neighbour is left for a side to grow to
  walker.walk(points, tris, 0);
  const corners = walker.count;
  for (let i = 0; i < corners; i++) { look(found[i]); claim(found[i], left >= 0 ? 0 : 1, 1); }
  for (let i = 0; i < corners; i++) {
    for (let k = first[found[i]]; k < first[found[i] + 1]; k++) {
      const v = next[k];
      if (claimed[v]) continue;
      walker.measure(v, segment[found[i]]);
      look(v);
      if (!(out > OUT)) claim(v, left >= 0 ? 0 : 1, 1);
    }
  }
  // The side with less skin so far grows, until one is whole. So the work goes with the
  // smaller side, whatever the size of the body.
  for (;;) {
    const s = sides[0].skin <= sides[1].skin ? 0 : 1, side = sides[s];
    if (side.at === side.list.length) return side.list;
    const v = side.list[side.at++];
    for (let k = first[v]; k < first[v + 1]; k++) {
      const c = claimed[next[k]];
      if (c === 0) claim(next[k], s, 3);
      else if ((c - 1) % 2 !== s && (c > 2 || claimed[v] > 2)) return null;
    }
  }
}

/** Whether closed lines cut a mesh's skin in two, as a function of one. */
export function enclosing(mesh, grid) {
  const walker = meshWalker(mesh);
  return (line) => {
    const { points, tris } = ontoMesh(line, grid, mesh.indices, true);
    return points.length >= 12 && panelInside(mesh, walker, points, tris, grid) !== null;
  };
}

// --- Weights --------------------------------------------------------------------------

// The quads across a kind's full width that its profile needs. With fewer, a cut's narrow
// middle falls between the vertices in some places and on them in others, and shows as beads.
const QUADS_ACROSS = { soft: 3, fold: 6, panel: 3 };
// How fast the size of the mesh may change along a line, in mm a mm. The mesh's own size
// halves from one quad to the next.
const SIZE_SLOPE = 0.1;

// How many times wider than given a stroke is drawn at each point of its line, so that the
// mesh there can show it: 1 where the mesh is fine enough.
function widening(stroke, { positions: P, indices: I }, points, tris, grid) {
  const n = tris.length, needed = QUADS_ACROSS[stroke.kind] / strokeWidth(stroke), wide = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    // How far apart the vertices are across the line: the quad's extent that way, and no
    // more than its long side. A triangle's longest edge is the quad's diagonal, the other
    // two its sides, so the quad's two triangles agree.
    const p = 3 * Math.max(0, i - 1), q = 3 * Math.min(n - 1, i + 1), [nx, ny, nz] = grid.normal(tris[i]);
    const dx = points[q] - points[p], dy = points[q + 1] - points[p + 1], dz = points[q + 2] - points[p + 2];
    const x = ny * dz - nz * dy, y = nz * dx - nx * dz, z = nx * dy - ny * dx, l = hypot3(x, y, z);
    let extent = 0, longest = 0, long = 0, diagonal = 0;
    for (let c = 0; c < 3; c++) {
      const a = 3 * I[3 * tris[i] + c], b = 3 * I[3 * tris[i] + (c + 1) % 3];
      const ex = P[b] - P[a], ey = P[b + 1] - P[a + 1], ez = P[b + 2] - P[a + 2], edge = hypot3(ex, ey, ez);
      const spans = l > 0 ? Math.abs(ex * x + ey * y + ez * z) / l : edge;
      extent += spans;
      if (edge > longest) { long = longest; longest = edge; diagonal = spans; } else long = Math.max(long, edge);
    }
    wide[i] = Math.max(1, needed * Math.min(extent - diagonal, long));
  }
  const ease = (i, from) => {
    const a = 3 * i, b = 3 * from, away = hypot3(points[a] - points[b], points[a + 1] - points[b + 1], points[a + 2] - points[b + 2]);
    wide[i] = Math.max(wide[i], wide[from] - SIZE_SLOPE * needed * away);
  };
  // A panel's line ends where it starts, so its sizes are eased round it twice.
  for (let round = stroke.kind === "panel" ? 2 : 1; round > 0; round--) {
    for (let i = 1; i < n; i++) ease(i, i - 1);
    if (round > 1) wide[0] = Math.max(wide[0], wide[n - 1]);
    for (let i = n - 2; i >= 0; i--) ease(i, i + 1);
    if (round > 1) wide[n - 1] = Math.max(wide[n - 1], wide[0]);
  }
  return wide;
}

// A fold's or soft stroke's depth and half width at each point of its line: tapered at the
// ends, then wobbled. Wobble only takes away, so `width` stays the full visible width. `half` is
// as wide as it is drawn for the mesh; the caller makes `depth` as much shallower.
function sizesAlong(stroke, line, wide) {
  const points = line.length / 3, at = new Float64Array(points), depth = new Float64Array(points), half = new Float64Array(points);
  for (let i = 1, a = 0; i < points; i++, a += 3) at[i] = at[i - 1] + hypot3(line[a + 3] - line[a], line[a + 4] - line[a + 1], line[a + 5] - line[a + 2]);
  const length = at[points - 1], tapered = stroke.fade * length, width = strokeWidth(stroke), { wobble } = stroke;
  const seeds = [2, 3].map((which) => wobbleSeed(stroke, which));
  const less = (which, most, s) => 1 - most * wobble * (0.5 + 0.5 * noise(seeds[which], s / (WAVE * width)));
  for (let i = 0; i < points; i++) {
    const a = tapered > 0 ? smoothstep(Math.min(at[i], length - at[i]) / tapered) : 1;
    depth[i] = a; half[i] = 0.5 * width * (0.5 + 0.5 * a);
    if (wobble > 0) { depth[i] *= less(0, WOBBLE.depth, at[i]); half[i] *= less(1, WOBBLE.width, at[i]); }
    half[i] *= wide[i];
  }
  return { depth, half };
}

// A line as runs of points, [first, last], none of which comes back near itself: the way
// along it between two places in each other's reach is at most half a width longer than
// straight. Nearly every line is one run.
function runsOf(line, half) {
  const n = line.length / 3, runs = [], at = new Float64Array(n), balls = [];
  let from = 0;
  for (let i = 0; i < n; i++) {
    const x = line[3 * i], y = line[3 * i + 1], z = line[3 * i + 2];
    if (i > 0) at[i] = at[i - 1] + hypot3(x - line[3 * i - 3], y - line[3 * i - 2], z - line[3 * i - 1]);
    const meets = balls.some(({ first, last, x: cx, y: cy, z: cz, r, h }) => {
      if (last < from || !(hypot3(x - cx, y - cy, z - cz) - r < half[i] + h)) return false;
      for (let j = Math.max(first, from); j <= last; j++) {
        const straight = hypot3(x - line[3 * j], y - line[3 * j + 1], z - line[3 * j + 2]);
        if (straight < half[i] + half[j] && at[i] - at[j] > straight + Math.max(half[i], half[j])) return true;
      }
      return false;
    });
    if (meets && i - 1 > from) { runs.push([from, i - 1]); from = i - 1; }
    if (i % BLOCK === BLOCK - 1) {
      const first = i - BLOCK + 1;
      let r = 0, h = 0;
      for (let j = first; j <= i; j++) { r = Math.max(r, hypot3(x - line[3 * j], y - line[3 * j + 1], z - line[3 * j + 2])); h = Math.max(h, half[j]); }
      balls.push({ first, last: i, x, y, z, r, h });
    }
  }
  runs.push([from, n - 1]);
  return runs;
}

const lengthOf = (line) => {
  let sum = 0;
  for (let i = 3; i < line.length; i += 3) sum += hypot3(line[i] - line[i - 3], line[i + 1] - line[i - 2], line[i + 2] - line[i - 1]);
  return sum;
};

/**
 * Which vertices each stroke reaches, and how strongly.
 * @param {{ positions: Float64Array, indices: Uint32Array }} mesh  the refined, unmoved mesh
 * @param {(Float64Array | null)[]} lines  layPaths' lines, one a stroke
 * @param {object[]} strokes  readStrokes' strokes
 * @returns {object} the Weights stroke-move.js takes; `skipped`, the panels whose sides are
 *   one skin on this mesh, as layPaths names them; `idle`, the other strokes that have a line
 *   and are left out, { stroke: its number, reason }, which reach nothing; and `near`, for turnDiagonals: how far each
 *   vertex is from the line of the stroke that shapes it most, in half widths (Infinity past
 *   1), and which way that line runs there. A stroke with no line reaches nothing.
 */
export function strokeWeights(mesh, lines, strokes) {
  const grid = meshGrid(mesh), walker = meshWalker(mesh), { found, segment, along, away } = walker;
  const vertex = [], w = [], rim = [], start = new Uint32Array(strokes.length + 1), skipped = [], idle = [];
  const near = { off: new Float32Array(mesh.positions.length / 3).fill(Infinity), way: new Float32Array(mesh.positions.length) };
  const add = (v, weight, raised) => {
    if (weight > LEAST_WEIGHT || raised > LEAST_WEIGHT) { vertex.push(v); w.push(weight); rim.push(raised); }
  };
  // Segment k of the current line passes vertex v, `off` half widths away. Where strokes meet,
  // the widest fold or panel edge has the say, a fold being about as deep as it is wide and a
  // soft stroke gentle: the amounts themselves must not decide.
  const rank = new Float32Array(near.off.length).fill(-1);
  let own = 0, peak = 0;   // `peak`: the most any vertex takes of the current line, before the mesh flattens it
  const passes = (v, off, points, k) => {
    if (own < rank[v] || (own === rank[v] && !(off < near.off[v]))) return;
    rank[v] = own;
    near.off[v] = off;
    for (let c = 0; c < 3; c++) near.way[3 * v + c] = points[3 * k + 3 + c] - points[3 * k + c];
  };
  strokes.forEach((stroke, s) => {
    own = stroke.kind === "soft" ? 0 : Math.fround(strokeWidth(stroke));
    peak = 0;
    const { points, tris } = lines[s] ? ontoMesh(lines[s], grid, mesh.indices, stroke.kind === "panel") : { points: [] };
    const left = skipped.length;
    if (points.length >= 6) (stroke.kind === "panel" ? weighPanel : weighLine)(stroke, points, tris);
    // By its own weights, whatever covers it.
    const drop = () => { vertex.length = w.length = rim.length = start[s]; };
    const faint = stroke.fade > 0 && lengthOf(points) < strokeWidth(stroke) && peak < LEAST_PEAK;
    if (lines[s] && skipped.length === left && (faint || vertex.length === start[s])) {
      drop();
      if (faint) weighLine({ ...stroke, fade: 0 }, points, tris);
      idle.push({ stroke: s, reason: vertex.length > start[s] ? FADES_OUT : MOVES_NOTHING });
      drop();
    }
    start[s + 1] = vertex.length;
  });

  // A line that comes back to itself is weighed in runs that do not, and each vertex takes
  // the most of any, so a tapered end never cuts into the full depth it crosses.
  function weighLine(stroke, points, tris) {
    const wide = widening(stroke, mesh, points, tris, grid), { depth, half } = sizesAlong(stroke, points, wide), fold = stroke.kind === "fold";
    const strength = depth.map((a, i) => a / wide[i]), runs = runsOf(points, half), most = runs.length > 1 ? new Map() : null;
    for (const [from, to] of runs) {
      walker.walk(points.subarray(3 * from, 3 * to + 3), tris.slice(from, to + 1), half.subarray(from, to + 1).reduce((a, b) => Math.max(a, b)));
      for (let i = 0; i < walker.count; i++) {
        const v = found[i], k = from + segment[v], t = along[v], x = away(v) / (half[k] + t * (half[k + 1] - half[k]));
        if (!(x < 1)) continue;
        passes(v, x, points, k);
        const shape = fold ? cutAt(x) : softAt(x), a = strength[k] + t * (strength[k + 1] - strength[k]), weight = a * shape, raised = fold ? a * stroke.rim * rimAt(x) : 0;
        peak = Math.max(peak, (depth[k] + t * (depth[k + 1] - depth[k])) * shape);
        const had = most?.get(v);
        if (had) { had[0] = Math.max(had[0], weight); had[1] = Math.max(had[1], raised); }
        else if (most) most.set(v, [weight, raised]);
        else add(v, weight, raised);
      }
    }
    most?.forEach(([weight, raised], v) => add(v, weight, raised));
  }

  function weighPanel(stroke, points, tris) {
    const inner = panelInside(mesh, walker, points, tris, grid), edge = clamp(stroke.edge, ...WIDTHS);
    if (!inner) { skipped.push({ name: stroke.name, reason: HOLDS_NOTHING }); return; }
    const wide = widening(stroke, mesh, points, tris, grid), inside = new Uint8Array(mesh.positions.length / 3);
    for (const v of inner) inside[v] = 1;
    walker.walk(points, tris, (edge / 2) * wide.reduce((a, b) => Math.max(a, b)));
    for (let i = 0; i < walker.count; i++) {
      const v = found[i], k = segment[v], off = away(v) / (edge * (wide[k] + along[v] * (wide[k + 1] - wide[k])));
      if (off < 0.5) passes(v, 2 * off, points, k);
      add(v, smoothstep(0.5 + (inside[v] ? off : -off)), 0);
      inside[v] = 0;
    }
    for (const v of inner) if (inside[v]) add(v, 1, 0);
  }

  return { count: strokes.length, start, kind: Uint8Array.from(strokes, ({ kind }) => KIND[kind]),
    vertex: Uint32Array.from(vertex), w: Float32Array.from(w), rim: Float32Array.from(rim), skipped, idle, near };
}
