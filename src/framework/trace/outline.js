// Outlines of a colour map, traced so that neighbouring colours TILE.
//
// The outlines run on the grid of pixel corners, not through pixel centres, so
// the boundary between two labels is one line that both labels use. That line
// is cut into CHAINS at the junctions (corners where three or four boundary
// segments meet) and at the corners of the image. Each chain separates exactly two labels, is simplified ONCE,
// and is then used by both neighbours, one of them in reverse. Two colours
// therefore meet point for point at any amount of simplification.
//
// Coordinates here are pixel corners: x right, y DOWN. A region's outer ring
// runs clockwise on screen (counter-clockwise once y is flipped up, which the
// document writer does) and its holes the other way. A ring has no repeated
// closing point.
//
// Connectivity is 4-neighbour for every label: two pixels of one label that
// touch only at a corner belong to different regions, so a region never
// pinches to zero width.

import { NONE, regionsOf } from "./label-map.js";

/** @typedef {[number, number][]} Ring */
/** @typedef {import("./label-map.js").LabelMap} LabelMap */

const E = 0, S = 1, W = 2, N = 3;
const DX = [1, 0, -1, 0], DY = [0, 1, 0, -1];
const CROSS_CELL = 8;
const MIN_AREA = 1e-9;

// ---- simplification -------------------------------------------------------

/** Drop every point that lies exactly on the line through its neighbours. */
function dropCollinear(pts, cyclic) {
  const n = pts.length;
  if (n < 3) return pts.slice();
  const out = [];
  for (let i = 0; i < n; i++) {
    if (!cyclic && (i === 0 || i === n - 1)) { out.push(pts[i]); continue; }
    const a = pts[(i + n - 1) % n], b = pts[i], c = pts[(i + 1) % n];
    if ((b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]) !== 0) out.push(b);
  }
  return out.length >= (cyclic ? 3 : 2) ? out : pts.slice();
}

/** One [1, 2, 1] / 4 pass. End points are fixed, unless the chain is `cyclic`. */
function smoothOnce(pts, cyclic) {
  const n = pts.length;
  const out = new Array(n);
  for (let i = 0; i < n; i++) {
    if (!cyclic && (i === 0 || i === n - 1)) { out[i] = pts[i]; continue; }
    const a = pts[(i + n - 1) % n], b = pts[i], c = pts[(i + 1) % n];
    out[i] = [(a[0] + 2 * b[0] + c[0]) / 4, (a[1] + 2 * b[1] + c[1]) / 4];
  }
  return out;
}

function distToSegment2(p, a, b) {
  const vx = b[0] - a[0], vy = b[1] - a[1];
  const wx = p[0] - a[0], wy = p[1] - a[1];
  const len2 = vx * vx + vy * vy;
  let t = len2 > 0 ? (wx * vx + wy * vy) / len2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const dx = wx - t * vx, dy = wy - t * vy;
  return dx * dx + dy * dy;
}

/** Ramer–Douglas–Peucker over pts[from..to]: marks the points to keep. */
function rdp(pts, from, to, tol2, keep) {
  const stack = [from, to];
  while (stack.length) {
    const hi = stack.pop(), lo = stack.pop();
    let worst = -1, at = -1;
    for (let i = lo + 1; i < hi; i++) {
      const d = distToSegment2(pts[i], pts[lo], pts[hi]);
      if (d > worst) { worst = d; at = i; }
    }
    if (at >= 0 && worst > tol2) {
      keep[at] = 1;
      stack.push(lo, at, at, hi);
    }
  }
}

/**
 * Simplify a chain to within `tol` of itself. An open chain keeps its two end
 * points. A `loop` (a closed chain, or an open one that starts and ends at the
 * same junction) keeps its first point and at least two more.
 */
function simplify(pts, tol, loop, closed) {
  const n = pts.length;
  const keep = new Uint8Array(n);
  const tol2 = tol * tol;
  if (!loop) {
    keep[0] = keep[n - 1] = 1;
    rdp(pts, 0, n - 1, tol2, keep);
  } else {
    // Anchor on the first point and on the point farthest from it.
    const ring = closed ? [...pts, pts[0]] : pts;
    const last = ring.length - 1;
    let far = 1, farD = -1;
    for (let i = 1; i < last; i++) {
      const dx = ring[i][0] - ring[0][0], dy = ring[i][1] - ring[0][1];
      if (dx * dx + dy * dy > farD) { farD = dx * dx + dy * dy; far = i; }
    }
    const k = new Uint8Array(ring.length);
    k[0] = k[far] = k[last] = 1;
    rdp(ring, 0, far, tol2, k);
    rdp(ring, far, last, tol2, k);
    let count = 0;
    for (let i = 0; i < last; i++) count += k[i];
    if (count < 3) {                                       // keep the point farthest off the anchor line
      let off = -1, offD = -1;
      for (let i = 1; i < last; i++) {
        if (k[i]) continue;
        const d = distToSegment2(ring[i], ring[0], ring[far]);
        if (d > offD) { offD = d; off = i; }
      }
      if (off >= 0) k[off] = 1;
    }
    for (let i = 0; i < n; i++) keep[i] = k[i];
    if (!closed) keep[n - 1] = 1;
  }
  const out = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(pts[i]);
  return out;
}

// ---- checks on the simplified chains --------------------------------------

const orient = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);

/** The chains that cross another chain, or themselves, at their current level. */
function crossingChains(chains) {
  const cells = new Map();
  const segs = [];                                         // [chainIndex, a, b]
  chains.forEach((chain, ci) => {
    const pts = chain.levels[chain.level];
    const n = pts.length, count = chain.closed ? n : n - 1;
    for (let i = 0; i < count; i++) {
      const a = pts[i], b = pts[(i + 1) % n];
      const id = segs.length;
      segs.push([ci, a, b]);
      const x0 = Math.floor(Math.min(a[0], b[0]) / CROSS_CELL), x1 = Math.floor(Math.max(a[0], b[0]) / CROSS_CELL);
      const y0 = Math.floor(Math.min(a[1], b[1]) / CROSS_CELL), y1 = Math.floor(Math.max(a[1], b[1]) / CROSS_CELL);
      for (let cy = y0; cy <= y1; cy++) {
        for (let cx = x0; cx <= x1; cx++) {
          const key = cy * 65536 + cx;
          const list = cells.get(key);
          if (list) list.push(id); else cells.set(key, [id]);
        }
      }
    }
  });
  const bad = new Set();
  for (const list of cells.values()) {
    for (let i = 0; i < list.length; i++) {
      const [ci, a, b] = segs[list[i]];
      for (let j = i + 1; j < list.length; j++) {
        const [cj, c, d] = segs[list[j]];
        if (a === c || a === d || b === c || b === d) continue;      // neighbours on one chain
        const o1 = orient(a, b, c), o2 = orient(a, b, d);
        if ((o1 > 0 && o2 > 0) || (o1 < 0 && o2 < 0) || (o1 === 0 && o2 === 0)) continue;
        const o3 = orient(c, d, a), o4 = orient(c, d, b);
        if ((o3 > 0 && o4 > 0) || (o3 < 0 && o4 < 0)) continue;
        // A shared end point (two chains at one junction) is not a crossing.
        if ((a[0] === c[0] && a[1] === c[1]) || (a[0] === d[0] && a[1] === d[1])
          || (b[0] === c[0] && b[1] === c[1]) || (b[0] === d[0] && b[1] === d[1])) continue;
        bad.add(ci); bad.add(cj);
      }
    }
  }
  return bad;
}

function signedArea(ring) {
  let a = 0;
  for (let i = 0, n = ring.length; i < n; i++) {
    const p = ring[i], q = ring[(i + 1) % n];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
}

function pointInRing(p, ring) {
  let inside = false;
  for (let i = 0, n = ring.length, j = n - 1; i < n; j = i++) {
    const a = ring[i], b = ring[j];
    if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < a[0] + ((p[1] - a[1]) / (b[1] - a[1])) * (b[0] - a[0])) inside = !inside;
  }
  return inside;
}

// ---- the tracer -----------------------------------------------------------

const boxOf = (pts) => {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of pts) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  return [x0, y0, x1, y1];
};
const inBox = (p, box) => p[0] >= box[0] && p[0] <= box[2] && p[1] >= box[1] && p[1] <= box[3];

/**
 * Trace a colour map to outlines.
 *
 * `smoothPx` is how far a boundary may move when it is straightened; 0 returns
 * the pixel cracks exactly (only points on a straight run are dropped).
 *
 * A simplification that would make two chains cross, flatten a ring to
 * nothing, turn one inside out or carry it out of the ring it sits in is
 * undone for the chains involved: they fall back to their smoothed points, and
 * if that is not enough to the pixel cracks. `stats.unsimplified` counts them.
 *
 * @param {LabelMap} map @param {number} smoothPx
 * @returns {{ shapes: Map<number, Ring[][]>, silhouette: Ring[][], stats: { chains: number, points: number, unsimplified: number } }}
 *   `shapes.get(label)` is that label's regions, each `[outer, ...holes]`. NONE has no entry.
 *   `silhouette` is every colour taken as one: the subject's outline, in the
 *   colours' own boundary points.
 */
export function traceOutlines(map, smoothPx) {
  const { width: Wd, height: Ht, labels } = map;
  const lab = (x, y) => (x < 0 || y < 0 || x >= Wd || y >= Ht ? NONE : labels[y * Wd + x]);

  // A crack is a unit boundary segment between two pixel corners. A horizontal
  // crack h(x, y) runs from corner (x, y) to (x + 1, y), between pixel (x, y − 1)
  // above and (x, y) below. A vertical crack v(x, y) runs from corner (x, y) to
  // (x, y + 1), between pixel (x − 1, y) and (x, y).
  const HN = Wd * (Ht + 1);
  const hId = (x, y) => y * Wd + x;
  const vId = (x, y) => HN + y * (Wd + 1) + x;
  const hHas = (x, y) => x >= 0 && x < Wd && y >= 0 && y <= Ht && lab(x, y - 1) !== lab(x, y);
  const vHas = (x, y) => x >= 0 && x <= Wd && y >= 0 && y < Ht && lab(x - 1, y) !== lab(x, y);
  /** The crack leaving corner (x, y) in direction d, or −1. */
  const crackFrom = (x, y, d) => {
    if (d === E) return hHas(x, y) ? hId(x, y) : -1;
    if (d === W) return hHas(x - 1, y) ? hId(x - 1, y) : -1;
    if (d === S) return vHas(x, y) ? vId(x, y) : -1;
    return vHas(x, y - 1) ? vId(x, y - 1) : -1;
  };
  const degree = (x, y) => (crackFrom(x, y, E) >= 0) + (crackFrom(x, y, S) >= 0)
    + (crackFrom(x, y, W) >= 0) + (crackFrom(x, y, N) >= 0);

  // A chain ends at a junction, and at a corner of the image: a subject that
  // fills the picture keeps its four corners where they are.
  const isNode = (x, y) => {
    const deg = degree(x, y);
    return deg >= 3 || (deg === 2 && (x === 0 || x === Wd) && (y === 0 || y === Ht));
  };

  // 1. Cut the cracks into chains: node to node, then the loops.
  const total = HN + (Wd + 1) * Ht;
  const chainOf = new Int32Array(total).fill(-1);
  const alongChain = new Uint8Array(total);                // 1: the chain runs the crack E or S
  const chains = [];
  const walk = (x0, y0, d0) => {
    const id = chains.length;
    const pts = [[x0, y0]];
    let x = x0, y = y0, d = d0;
    for (;;) {
      const c = crackFrom(x, y, d);
      chainOf[c] = id;
      alongChain[c] = d === E || d === S ? 1 : 0;
      x += DX[d]; y += DY[d];
      if ((x === x0 && y === y0) || isNode(x, y)) break;
      pts.push([x, y]);
      const back = (d + 2) % 4;
      for (let nd = 0; nd < 4; nd++) {
        if (nd !== back && crackFrom(x, y, nd) >= 0) { d = nd; break; }
      }
    }
    const closed = x === x0 && y === y0 && !isNode(x0, y0);
    if (!closed) pts.push([x, y]);
    chains.push({ raw: pts, closed, loop: closed || (x === x0 && y === y0) });
  };
  for (let pass = 0; pass < 2; pass++) {                   // pass 0: from nodes; pass 1: loops
    for (let y = 0; y <= Ht; y++) {
      for (let x = 0; x <= Wd; x++) {
        if (pass === 0 ? !isNode(x, y) : degree(x, y) !== 2) continue;
        for (let d = 0; d < 4; d++) {
          const c = crackFrom(x, y, d);
          if (c >= 0 && chainOf[c] < 0) walk(x, y, d);
        }
      }
    }
  }

  // 2. Simplify each chain once. Three levels: simplified, smoothed, the cracks.
  for (const chain of chains) {
    const cracks = dropCollinear(chain.raw, chain.closed);
    if (!(smoothPx > 0)) {
      chain.levels = [cracks, cracks, cracks];
    } else {
      const smooth = smoothOnce(smoothOnce(chain.raw, chain.closed), chain.closed);
      chain.levels = [simplify(smooth, smoothPx, chain.loop, chain.closed), dropCollinear(smooth, chain.closed), cracks];
    }
    chain.level = 0;
  }

  // 3. Walk each region's boundary, the region on the right hand (clockwise on
  //    screen for an outer ring). A ring is a run of whole chains. Done twice:
  //    for the colours, and for the SILHOUETTE (every colour taken as one), whose
  //    boundary is made of the same chains, so it has the colours' own points.
  const merged = { width: Wd, height: Ht, labels: labels.map((l) => (l === NONE ? NONE : 0)) };
  const labM = (x, y) => (x < 0 || y < 0 || x >= Wd || y >= Ht ? NONE : merged.labels[y * Wd + x]);
  const traceRings = (labOf, regionOf) => {
    const seen = new Uint8Array(total * 2);                // crack × direction (0: E or S, 1: W or N)
    const rings = [];                                      // { region, label, runs: [chainIndex, forward][], sign }
    const traceRing = (x0, y0, d0, px, py) => {
      const label = labOf(px, py);
      const perEdge = [];
      let x = x0, y = y0, d = d0, area2 = 0;
      do {
        const c = crackFrom(x, y, d);
        const positive = d === E || d === S;
        seen[c * 2 + (positive ? 0 : 1)] = 1;
        perEdge.push(chainOf[c], positive === (alongChain[c] === 1) ? 1 : 0);
        const nx = x + DX[d], ny = y + DY[d];
        area2 += x * ny - nx * y;
        x = nx; y = ny;
        // The pixels ahead of the corner just reached: front-right and front-left.
        let frx, fry, flx, fly;
        if (d === E) { frx = x; fry = y; flx = x; fly = y - 1; }
        else if (d === S) { frx = x - 1; fry = y; flx = x; fly = y; }
        else if (d === W) { frx = x - 1; fry = y - 1; flx = x - 1; fly = y; }
        else { frx = x; fry = y - 1; flx = x - 1; fly = y - 1; }
        if (labOf(frx, fry) !== label) d = (d + 1) % 4;    // round this pixel's corner
        else if (labOf(flx, fly) === label) d = (d + 3) % 4;
      } while (x !== x0 || y !== y0 || d !== d0);
      // Rotate to a chain boundary, then fold the edges into runs.
      const n = perEdge.length / 2;
      let start = 0;
      for (let i = 0; i < n; i++) {
        if (perEdge[i * 2] !== perEdge[((i + n - 1) % n) * 2]) { start = i; break; }
      }
      const runs = [];
      for (let k = 0; k < n; k++) {
        const i = (start + k) % n;
        if (k === 0 || perEdge[i * 2] !== runs[runs.length - 1][0]) runs.push([perEdge[i * 2], perEdge[i * 2 + 1]]);
      }
      rings.push({ region: regionOf(px, py), label, runs, sign: area2 > 0 ? 1 : -1 });
    };
    // A crack between two colours is no boundary of the silhouette.
    const edge = (ax, ay, bx, by) => labOf(ax, ay) !== labOf(bx, by);
    for (let y = 0; y <= Ht; y++) {
      for (let x = 0; x < Wd; x++) {
        if (!edge(x, y - 1, x, y)) continue;
        const c = hId(x, y);
        if (labOf(x, y) !== NONE && !seen[c * 2]) traceRing(x, y, E, x, y);
        if (labOf(x, y - 1) !== NONE && !seen[c * 2 + 1]) traceRing(x + 1, y, W, x, y - 1);
      }
    }
    for (let y = 0; y < Ht; y++) {
      for (let x = 0; x <= Wd; x++) {
        if (!edge(x - 1, y, x, y)) continue;
        const c = vId(x, y);
        if (labOf(x - 1, y) !== NONE && !seen[c * 2]) traceRing(x, y, S, x - 1, y);
        if (labOf(x, y) !== NONE && !seen[c * 2 + 1]) traceRing(x, y + 1, N, x, y);
      }
    }
    const byRegion = new Map();
    for (const ring of rings) {
      const list = byRegion.get(ring.region);
      if (list) list.push(ring); else byRegion.set(ring.region, [ring]);
    }
    return { rings, byRegion };
  };
  const idsOf = (m) => { const { ids } = regionsOf(m); return (x, y) => ids[y * m.width + x]; };
  const colour = traceRings(lab, idsOf(map));
  const whole = traceRings(labM, idsOf(merged));
  // And a third time for what is NOT subject: the empty areas. They give no
  // shape; their rings are the same chains again, and step 4 needs them to see
  // that a piece standing in an empty area (an island in a hole, or one piece
  // beside another) is still there after the chains round it are simplified.
  // The map is padded by one pixel so everything outside the image, and every
  // empty area that reaches its edge, is one region: the outside.
  const padded = { width: Wd + 2, height: Ht + 2, labels: new Uint8Array((Wd + 2) * (Ht + 2)) };
  for (let y = 0; y < Ht; y++) for (let x = 0; x < Wd; x++) padded.labels[(y + 1) * (Wd + 2) + x + 1] = labels[y * Wd + x] === NONE ? 0 : NONE;
  const labN = (x, y) => (x < 0 || y < 0 || x >= Wd || y >= Ht ? 0 : padded.labels[(y + 1) * (Wd + 2) + x + 1]);
  const paddedIds = regionsOf(padded).ids;
  const empty = traceRings(labN, (x, y) => paddedIds[(y + 1) * (Wd + 2) + x + 1]);

  const pointsOf = (ring) => {
    const out = [];
    for (const [ci, forward] of ring.runs) {
      const chain = chains[ci];
      const pts = chain.levels[chain.level];
      const n = pts.length;
      // Every run gives all its points but the last, which the next run starts
      // with. A closed chain has no repeated last point to leave off.
      const count = chain.closed ? n : n - 1;
      if (forward) for (let i = 0; i < count; i++) out.push(pts[i]);
      else for (let i = 0; i < count; i++) out.push(pts[n - 1 - i]);
    }
    return out;
  };

  // 4. Undo any simplification that broke the picture, until none does.
  for (;;) {
    const bad = crossingChains(chains);
    const blame = (ring) => { for (const [ci] of ring.runs) bad.add(ci); };
    for (const { rings, byRegion } of [colour, whole, empty]) {
      for (const ring of rings) { ring.points = pointsOf(ring); ring.box = boxOf(ring.points); }
      for (const list of byRegion.values()) {
        // The outside (an empty region that reaches the image's edge) has no outer ring.
        const outer = list.find((r) => r.sign > 0);
        for (const ring of list) {
          const area = signedArea(ring.points);
          if (ring.points.length < 3 || Math.abs(area) < MIN_AREA || (area > 0 ? 1 : -1) !== ring.sign) blame(ring);
          if (ring === outer || ring.points.length === 0) continue;
          // A hole must still sit inside its outer ring, and outside every other hole.
          const p = ring.points[0];
          if (outer && !pointInRing(p, outer.points)) { blame(ring); blame(outer); }
          for (const other of list) {
            if (other === ring || other === outer || !inBox(p, other.box)) continue;
            if (pointInRing(p, other.points)) { blame(ring); blame(other); }
          }
        }
      }
    }
    let moved = false;
    for (const ci of bad) {
      if (chains[ci].level < 2) { chains[ci].level++; moved = true; }
    }
    if (!moved) break;
  }

  // 5. Regions, in scan order, each [outer, ...holes].
  const regionsIn = ({ byRegion }) => [...byRegion.keys()].sort((a, b) => a - b).map((region) => {
    const list = byRegion.get(region);
    const outer = list.find((r) => r.sign > 0);
    return { label: outer.label, group: [outer.points, ...list.filter((r) => r !== outer).map((r) => r.points)] };
  });
  const shapes = new Map();
  let points = 0;
  for (const { label, group } of regionsIn(colour)) {
    for (const ring of group) points += ring.length;
    const all = shapes.get(label);
    if (all) all.push(group); else shapes.set(label, [group]);
  }
  const ordered = new Map([...shapes.entries()].sort((a, b) => a[0] - b[0]));
  let unsimplified = 0;
  if (smoothPx > 0) for (const chain of chains) if (chain.level > 0) unsimplified++;
  return {
    shapes: ordered,
    silhouette: regionsIn(whole).map((r) => r.group),
    stats: { chains: chains.length, points, unsimplified },
  };
}
