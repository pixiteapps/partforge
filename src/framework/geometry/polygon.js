// 2-D polygon helpers shared by parts that call kernel.prism().
import { isPathContour, contourToPoints, OFFSET_TOL } from "./profile.js";
import { strokeRegions } from "./stroke-outline.js";
import { profileArea } from "./contour-ops.js";
import { markHelperPoints } from "./helper-points.js";

// CCW polygon points for a circular-sector "pie" from the origin, radius tipR.
export function piePolygon(tipR, arcDeg, segs = 32) {
  const a = (arcDeg * Math.PI) / 180;
  const pts = [[0, 0]];
  const steps = Math.max(2, Math.ceil((segs * arcDeg) / 360));
  for (let i = 0; i <= steps; i++) {
    const t = (a * i) / steps;
    pts.push([tipR * Math.cos(t), tipR * Math.sin(t)]);
  }
  return markHelperPoints(pts);
}

// Vertex-up regular hexagon, circumradius r (flats facing ±X).
export function hexPolygon(r) {
  const pts = [];
  for (let i = 0; i < 6; i++) {
    const a = Math.PI / 2 + (i * Math.PI) / 3;
    pts.push([r * Math.cos(a), r * Math.sin(a)]);
  }
  return markHelperPoints(pts);
}

// Rectangle w×h centred at the origin with radius-r corners (r clamped to min(w,h)/2).
export function roundedRectPolygon(w, h, r, segs = 8) {
  r = Math.min(r, Math.min(w, h) / 2);
  const hw = w / 2, hh = h / 2;
  if (r <= 0) return markHelperPoints([[hw, -hh], [hw, hh], [-hw, hh], [-hw, -hh]]);
  const corners = [
    [hw - r, hh - r, 0],                 // top-right
    [-(hw - r), hh - r, Math.PI / 2],    // top-left
    [-(hw - r), -(hh - r), Math.PI],     // bottom-left
    [hw - r, -(hh - r), (3 * Math.PI) / 2], // bottom-right
  ];
  const pts = [];
  for (const [cx, cy, a0] of corners)
    for (let i = 0; i <= segs; i++) {
      const a = a0 + (Math.PI / 2) * (i / segs);
      pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
    }
  return markHelperPoints(pts);
}

// Regular n-gon, circumradius r. Vertex up by default; flat:true puts a flat edge up.
export function regularPolygon(n, r, { flat = false } = {}) {
  const base = Math.PI / 2 + (flat ? Math.PI / n : 0);
  const pts = [];
  for (let i = 0; i < n; i++) {
    const a = base + (2 * Math.PI * i) / n;
    pts.push([r * Math.cos(a), r * Math.sin(a)]);
  }
  return markHelperPoints(pts);
}

// Ellipse with semi-axes rx, ry.
export function ellipsePolygon(rx, ry, segs = 48) {
  const pts = [];
  for (let i = 0; i < segs; i++) {
    const a = (2 * Math.PI * i) / segs;
    pts.push([rx * Math.cos(a), ry * Math.sin(a)]);
  }
  return markHelperPoints(pts);
}

// Stadium/obround slot: two r-radius semicircles whose centres are `length` apart
// (overall length = length + 2r), centred at the origin, long axis along X.
export function slotPolygon(length, r, segs = 16) {
  const hl = length / 2;
  const pts = [];
  for (let i = 0; i <= segs; i++) { const a = -Math.PI / 2 + Math.PI * (i / segs); pts.push([hl + r * Math.cos(a), r * Math.sin(a)]); }
  for (let i = 0; i <= segs; i++) { const a = Math.PI / 2 + Math.PI * (i / segs); pts.push([-hl + r * Math.cos(a), r * Math.sin(a)]); }
  return markHelperPoints(pts);
}

// Star with `points` tips, alternating outer/inner radius. First tip points up.
export function starPolygon(points, outerR, innerR) {
  const pts = [];
  for (let i = 0; i < points * 2; i++) {
    const a = Math.PI / 2 + (Math.PI * i) / points;
    const rr = i % 2 === 0 ? outerR : innerR;
    pts.push([rr * Math.cos(a), rr * Math.sin(a)]);
  }
  return markHelperPoints(pts);
}

// Annular sector as a single closed contour (outer arc, then inner arc back).
// arcDeg must be < 360 — a full annulus is a contour-with-hole; cut an inner
// cylinder from an outer one for a full ring.
export function ringSectorPolygon(innerR, outerR, arcDeg, segs = 32) {
  if (arcDeg >= 360) throw new Error("ringSectorPolygon: arcDeg must be < 360 (use a cut for a full ring)");
  const a = (arcDeg * Math.PI) / 180;
  const steps = Math.max(2, Math.ceil((segs * arcDeg) / 360));
  const pts = [];
  for (let i = 0; i <= steps; i++) { const t = (a * i) / steps; pts.push([outerR * Math.cos(t), outerR * Math.sin(t)]); }
  for (let i = steps; i >= 0; i--) { const t = (a * i) / steps; pts.push([innerR * Math.cos(t), innerR * Math.sin(t)]); }
  return markHelperPoints(pts);
}

// Per-corner rounding geometry, shared verbatim by filletPolygon (which tessellates it)
// and roundedProfile (which emits it as a symbolic arc). Given a corner p0→p1→p2 and a
// requested radius r, returns the incoming/outgoing tangent points `a`/`b`, the arc centre
// `c`, the clamped radius `rr`, the short sweep `dA`, and the incoming start angle `a0` —
// or null for a corner that must stay sharp (zero-length edge or a straight/180° corner).
// The per-corner clamp (t ≤ min(l0,l2)/2) keeps neighbouring arcs from overlapping.
// Extracting this means the two consumers can never diverge on clamping/winding.
export function cornerArc(p0, p1, p2, r) {
  let v0 = [p0[0] - p1[0], p0[1] - p1[1]], v2 = [p2[0] - p1[0], p2[1] - p1[1]];
  const l0 = Math.hypot(v0[0], v0[1]), l2 = Math.hypot(v2[0], v2[1]);
  if (l0 < 1e-9 || l2 < 1e-9) return null;               // zero-length edge → sharp
  v0 = [v0[0] / l0, v0[1] / l0]; v2 = [v2[0] / l2, v2[1] / l2];
  const cosA = Math.max(-1, Math.min(1, v0[0] * v2[0] + v0[1] * v2[1]));
  const half = Math.acos(cosA) / 2;                      // half the corner's interior angle
  let bis = [v0[0] + v2[0], v0[1] + v2[1]];
  const bl = Math.hypot(bis[0], bis[1]);
  if (half < 1e-6 || bl < 1e-9) return null;             // straight (180°) corner → sharp
  bis = [bis[0] / bl, bis[1] / bl];
  let rr = r, t = r / Math.tan(half);                    // tangent setback along each edge
  const tmax = Math.min(l0, l2) / 2;                     // clamp: never past an edge midpoint
  if (t > tmax) { t = tmax; rr = t * Math.tan(half); }
  const a = [p1[0] + v0[0] * t, p1[1] + v0[1] * t];      // tangent point on the incoming edge
  const b = [p1[0] + v2[0] * t, p1[1] + v2[1] * t];      // tangent point on the outgoing edge
  const c = [p1[0] + bis[0] * (rr / Math.sin(half)), p1[1] + bis[1] * (rr / Math.sin(half))]; // arc center
  const a0 = Math.atan2(a[1] - c[1], a[0] - c[0]);
  let dA = Math.atan2(b[1] - c[1], b[0] - c[0]) - a0;     // sweep the SHORT arc from a to b
  while (dA <= -Math.PI) dA += 2 * Math.PI;
  while (dA > Math.PI) dA -= 2 * Math.PI;
  return { a, b, c, rr, dA, a0 };
}

// Round every corner of a CCW polygon: each vertex is replaced by a tangent circular
// arc of radius r, tessellated with `segs` segments per corner (default 8, matching
// roundedRectPolygon). Returns a plain [[x,y],…] point list usable by prism/extrude/loft
// on BOTH kernels by construction. Corners are CLAMPED per-corner: r is reduced so an
// arc's tangent points never pass the midpoint of either adjacent edge, so neighbouring
// rounded corners can never overlap (pass a very large r to fully round every corner).
// Intended for convex CCW outlines (brackets, gussets, pads, knob/star profiles); a
// reflex corner is still rounded but its arc is placed on the angle bisector.
// NOTE: bakes each arc into `segs` straight facets, so STEP export of a filletPolygon
// part has faceted (LINE) corners; for mathematically-true CIRCLE corners in STEP use
// roundedProfile, which carries the arc symbolically to both backends.
export function filletPolygon(points, r, { segs = 8 } = {}) {
  const n = points.length;
  if (n < 3) throw new Error("filletPolygon: need at least 3 points");
  if (!(r > 0)) throw new Error("filletPolygon: r must be > 0");
  const out = [];
  for (let i = 0; i < n; i++) {
    const arc = cornerArc(points[(i - 1 + n) % n], points[i], points[(i + 1) % n], r);
    if (!arc) { out.push([points[i][0], points[i][1]]); continue; } // sharp corner
    const { c, rr, dA, a0 } = arc;
    for (let s = 0; s <= segs; s++) {
      const ang = a0 + dA * (s / segs);
      out.push([c[0] + rr * Math.cos(ang), c[1] + rr * Math.sin(ang)]);
    }
  }
  return markHelperPoints(out);
}

// Unit direction a path is heading at its current end, from the segments so far
// (line: its direction; arc: perpendicular to the radius, in the sweep direction;
// cubic: to - c2). null with no segments or a zero-length final step.
function pathEndTangent(start, segments) {
  const n = segments.length;
  if (n === 0) return null;
  const seg = segments[n - 1];
  const prev = n > 1 ? segments[n - 2].to : start;
  let d;
  if (seg.c2) d = [seg.to[0] - seg.c2[0], seg.to[1] - seg.c2[1]];
  else if (seg.via) {
    const [ax, ay] = prev, [bx, by] = seg.via, [cx, cy] = seg.to;
    const det = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by));
    if (Math.abs(det) < 1e-12) d = [cx - bx, cy - by]; // collinear: a straight run
    else {
      const a2 = ax * ax + ay * ay, b2 = bx * bx + by * by, c2 = cx * cx + cy * cy;
      const ox = (a2 * (by - cy) + b2 * (cy - ay) + c2 * (ay - by)) / det;
      const oy = (a2 * (cx - bx) + b2 * (ax - cx) + c2 * (bx - ax)) / det;
      const ccw = (bx - ax) * (cy - by) - (by - ay) * (cx - bx) > 0;
      const rx = cx - ox, ry = cy - oy;
      d = ccw ? [-ry, rx] : [ry, -rx];
    }
  } else d = [seg.to[0] - prev[0], seg.to[1] - prev[1]];
  const len = Math.hypot(d[0], d[1]);
  return len > 0 ? [d[0] / len, d[1] / len] : null;
}

const SPIRAL_MAX_DEPTH = 12;          // halvings of one 45-degree span
const MAX_SPIRAL_SEGMENTS = 20000;     // cubics one spiralTo may emit

// Fluent builder for a curve-native path contour { start, segments }. Segment kinds:
// lineTo → {to}, arcTo → {to,via} (three-point arc) or {to,via} computed from a radius
// spec, cubicTo → {to,c1,c2} (cubic Bézier). close() returns the plain contour object
// (feeds extrude/revolve/prism), not a Solid.
export function pathProfile(start) {
  const fin2 = (p, what) => {
    if (!Array.isArray(p) || p.length < 2 || !Number.isFinite(p[0]) || !Number.isFinite(p[1]))
      throw new Error(`pathProfile: ${what} must be a finite [x,y]`);
    return [p[0], p[1]];
  };
  const s = fin2(start, "start");
  let cur = s;
  const segments = [];
  const api = {
    lineTo(to) {
      const p = fin2(to, "lineTo point");
      segments.push({ to: p });
      cur = p;
      return api;
    },
    // arcTo(to, via) is the three-point form: `via` is any point on the arc.
    // arcTo(to, { r, sweep?, large? }) is the radius form: `via` is computed here
    // from the current point, `to`, and the radius spec so the emitted segment is
    // byte-for-byte what the three-point form emits (see docs/AUTHORING-PARTS.md).
    arcTo(to, second) {
      const p1 = fin2(to, "arcTo point");
      if (Array.isArray(second)) {
        const via = fin2(second, "arcTo via");
        segments.push({ to: p1, via });
        cur = p1;
        return api;
      }
      if (second !== null && typeof second === "object") {
        const ARC_SPEC_KEYS = ["r", "sweep", "large"];
        const unknownKeys = Object.keys(second).filter((k) => !ARC_SPEC_KEYS.includes(k));
        if (unknownKeys.length > 0)
          throw new Error(
            `pathProfile: arcTo arc spec has unknown ${unknownKeys.length > 1 ? "keys" : "key"} ${unknownKeys.map((k) => JSON.stringify(k)).join(", ")} — the keys are r, sweep, large`,
          );
        const { r, sweep = "ccw", large = false } = second;
        // Cheap key/enum/boolean checks run BEFORE the numeric ones below, so a
        // typo'd sweep/large is reported on its own rather than being masked by
        // an unrelated radius complaint on the same call.
        if (sweep !== "ccw" && sweep !== "cw")
          throw new Error(`pathProfile: arcTo sweep must be "ccw" or "cw", got ${JSON.stringify(sweep)}`);
        if (typeof large !== "boolean")
          throw new Error("pathProfile: arcTo large must be a boolean");
        const [x0, y0] = cur;
        const [x1, y1] = p1;
        const dx = x1 - x0, dy = y1 - y0;
        const d = Math.hypot(dx, dy);
        if (d < 1e-9)
          throw new Error(`pathProfile: arcTo to (${x1}, ${y1}) coincides with the current point`);
        if (!(r > 0) || !Number.isFinite(r))
          throw new Error(`pathProfile: arcTo r must be > 0 and finite, got ${JSON.stringify(r)}`);
        if (r < d / 2 - 1e-9)
          throw new Error(
            `pathProfile: arcTo r=${r} is shorter than half the chord (${(d / 2).toFixed(4)}) from (${x0}, ${y0}) to (${x1}, ${y1}) — the smallest arc that can join these points has r=${(d / 2).toFixed(4)} (a semicircle)`,
          );
        const rr = Math.max(r, d / 2);                    // absorb the 1e-9 tolerance so h is never NaN
        const h = Math.sqrt(rr * rr - (d / 2) * (d / 2));  // centre's distance from the chord midpoint
        const ux = dx / d, uy = dy / d;                    // unit chord direction
        const nx = -uy, ny = ux;                           // unit LEFT normal of the direction of travel
        const mx = (x0 + x1) / 2, my = (y0 + y1) / 2;
        const side = sweep === "ccw" ? -1 : 1;             // which side of the chord the arc bulges to
        const sgn = large ? side : -side;
        const cx = mx + nx * h * sgn, cy = my + ny * h * sgn;
        const via = [cx + nx * rr * side, cy + ny * rr * side]; // the arc's midpoint
        segments.push({ to: p1, via });
        cur = p1;
        return api;
      }
      throw new Error("pathProfile: arcTo needs a via [x,y] or an { r, sweep?, large? } arc spec");
    },
    cubicTo(to, c1, c2) {
      const p = fin2(to, "cubicTo point");
      segments.push({ to: p, c1: fin2(c1, "cubicTo c1"), c2: fin2(c2, "cubicTo c2") });
      cur = p;
      return api;
    },
    // smoothTo(points, { startTangent?, endTangent? }): a smooth curve through `points`,
    // one cubic per point (centripetal Catmull-Rom, alpha 0.5, as Béziers). It leaves the
    // current point along startTangent, else the previous segment's end direction, else
    // the natural end condition; it arrives along endTangent, else the natural one.
    smoothTo(points, opts) {
      opts = opts ?? {};
      if (!Array.isArray(points) || points.length < 1)
        throw new Error("pathProfile: smoothTo needs at least one point");
      const pts = points.map((q, i) => fin2(q, `smoothTo point ${i}`));
      let before = cur;
      pts.forEach((q, i) => {
        if (q[0] === before[0] && q[1] === before[1])
          throw new Error(`pathProfile: smoothTo point ${i} repeats the point before it`);
        before = q;
      });
      const dir = (v, what) => {
        const f = fin2(v, what), l = Math.hypot(f[0], f[1]);
        if (!(l > 0)) throw new Error(`pathProfile: ${what} must not be zero`);
        return [f[0] / l, f[1] / l];
      };
      const t0 = opts.startTangent ? dir(opts.startTangent, "smoothTo startTangent") : pathEndTangent(s, segments);
      const t1 = opts.endTangent ? dir(opts.endTangent, "smoothTo endTangent") : null;
      const P = [cur, ...pts];
      const n = P.length;
      const ph0 = [2 * P[0][0] - P[1][0], 2 * P[0][1] - P[1][1]];
      const phN = [2 * P[n - 1][0] - P[n - 2][0], 2 * P[n - 1][1] - P[n - 2][1]];
      const at = (i) => (i < 0 ? ph0 : i >= n ? phN : P[i]);
      const dist = (a, b) => Math.sqrt(Math.hypot(b[0] - a[0], b[1] - a[1]));
      for (let i = 0; i < n - 1; i++) {
        const p0 = at(i - 1), p1 = P[i], p2 = P[i + 1], p3 = at(i + 2);
        const d1 = dist(p0, p1), d2 = dist(p1, p2), d3 = dist(p2, p3);
        const chord = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
        const comb = (a, b, c, ka, kb, kc, k) => [
          (ka * a[0] + kb * b[0] + kc * c[0]) / k, (ka * a[1] + kb * b[1] + kc * c[1]) / k];
        let c1, c2;
        if (i === 0 && t0) c1 = [p1[0] + t0[0] * chord / 3, p1[1] + t0[1] * chord / 3];
        else c1 = comb(p2, p0, p1, d1 * d1, -d2 * d2, 2 * d1 * d1 + 3 * d1 * d2 + d2 * d2, 3 * d1 * (d1 + d2));
        if (i === n - 2 && t1) c2 = [p2[0] - t1[0] * chord / 3, p2[1] - t1[1] * chord / 3];
        else c2 = comb(p1, p3, p2, d3 * d3, -d2 * d2, 2 * d3 * d3 + 3 * d3 * d2 + d2 * d2, 3 * d3 * (d3 + d2));
        segments.push({ to: [p2[0], p2[1]], c1, c2 });
      }
      cur = P[n - 1];
      return api;
    },
    // spiralTo(center, { sweep, pitch? | endRadius? }): an Archimedean spiral about `center`,
    // from the current point. `sweep` is degrees, positive counter-clockwise; the radius grows
    // by `pitch` per full turn (or reaches `endRadius` at the end). Emitted as cubic segments
    // whose end tangents are the spiral's own, split until the radius error is within OFFSET_TOL.
    // A span still off tolerance after SPIRAL_MAX_DEPTH halvings, or a spiral needing more
    // than MAX_SPIRAL_SEGMENTS cubics, is refused by name — never returned off tolerance.
    spiralTo(center, opts) {
      opts = opts ?? {};
      const c = fin2(center, "spiralTo center");
      const { sweep, pitch, endRadius } = opts;
      if (typeof sweep !== "number" || !Number.isFinite(sweep) || sweep === 0)
        throw new Error("pathProfile: spiralTo sweep must be a non-zero finite number of degrees");
      if (Math.abs(sweep) > 36000)
        throw new Error("pathProfile: spiralTo sweep must be at most 36000 degrees");
      if ((pitch === undefined) === (endRadius === undefined))
        throw new Error("pathProfile: spiralTo needs exactly one of pitch, endRadius");
      const r0 = Math.hypot(cur[0] - c[0], cur[1] - c[1]);
      if (!(r0 > 0)) throw new Error("pathProfile: spiralTo start radius is 0 (the centre is the current point)");
      const total = Math.abs(sweep) * Math.PI / 180, dir = sweep > 0 ? 1 : -1;
      const perTurn = pitch !== undefined ? pitch : (endRadius - r0) / (Math.abs(sweep) / 360);
      if (!Number.isFinite(perTurn)) throw new Error("pathProfile: spiralTo pitch or endRadius must be a finite number");
      const k = perTurn / (2 * Math.PI); // radius gained per radian turned
      if (!(r0 + k * total > 0)) throw new Error("pathProfile: spiralTo radius reaches 0 before the sweep ends");
      const a0 = Math.atan2(cur[1] - c[1], cur[0] - c[0]);
      const rAt = (f) => r0 + k * f;
      const pt = (f) => [c[0] + rAt(f) * Math.cos(a0 + dir * f), c[1] + rAt(f) * Math.sin(a0 + dir * f)];
      const vel = (f) => { // d point / d f
        const a = a0 + dir * f, r = rAt(f);
        return [k * Math.cos(a) - dir * r * Math.sin(a), k * Math.sin(a) + dir * r * Math.cos(a)];
      };
      const fit = (fa, fb, depth) => {
        const h = fb - fa, p0 = pt(fa), p1 = pt(fb), v0 = vel(fa), v1 = vel(fb);
        const c1 = [p0[0] + v0[0] * h / 3, p0[1] + v0[1] * h / 3];
        const c2 = [p1[0] - v1[0] * h / 3, p1[1] - v1[1] * h / 3];
        let worst = 0;
        for (let i = 1; i < 16; i++) {
          const t = i / 16, u = 1 - t;
          const x = u * u * u * p0[0] + 3 * u * u * t * c1[0] + 3 * u * t * t * c2[0] + t * t * t * p1[0];
          const y = u * u * u * p0[1] + 3 * u * u * t * c1[1] + 3 * u * t * t * c2[1] + t * t * t * p1[1];
          let da = dir * (Math.atan2(y - c[1], x - c[0]) - a0) - fa; // turned since fa, folded near the span
          da = ((da % (2 * Math.PI)) + 3 * Math.PI) % (2 * Math.PI) - Math.PI;
          worst = Math.max(worst, Math.abs(Math.hypot(x - c[0], y - c[1]) - rAt(fa + da)));
        }
        if (worst > OFFSET_TOL) {
          if (depth >= SPIRAL_MAX_DEPTH)
            throw new Error("pathProfile: spiralTo cannot hold 0.001 mm on this spiral — reduce pitch or sweep");
          const m = (fa + fb) / 2;
          fit(fa, m, depth + 1);
          fit(m, fb, depth + 1);
          return;
        }
        if (out.length >= MAX_SPIRAL_SEGMENTS)
          throw new Error(`pathProfile: spiralTo needs more than ${MAX_SPIRAL_SEGMENTS} segments — reduce pitch or sweep`);
        out.push({ to: p1, c1, c2 });
      };
      // Built aside and appended only once whole, so a refused spiral leaves the path as it was.
      const out = [];
      const spans = Math.ceil(total / (Math.PI / 4) - 1e-9);
      for (let i = 0; i < spans; i++) fit(total * i / spans, total * (i + 1) / spans, 0);
      segments.push(...out);
      cur = segments[segments.length - 1].to;
      return api;
    },
    close() {
      if (segments.length < 1) throw new Error("pathProfile: need ≥1 segment before close()");
      return { start: [s[0], s[1]], segments: segments.slice() }; // snapshot — chaining after close() must not mutate the returned contour
    },
    // stroke(width, { cap?, join? }): the path as an open centre line `width` wide, returned
    // as its finished filled outline — ONE region { outer, holes } (holes [] when none),
    // usable anywhere a profile is (k.shape2d, k.extrude, the *Profile helpers). A path
    // whose end meets its start is still stroked as an open path with two caps; a path that
    // closes on itself encloses a hole. `width` may instead be a list of [t, width] stops,
    // t running 0 to 1 along the path's length: the width eases smoothly between stops and
    // is constant outside them. A variable-width outline is cubics within OFFSET_TOL of the
    // true offset, never exact arcs.
    stroke(width, opts) {
      if (segments.length < 1) throw new Error("pathProfile: need ≥1 segment before stroke()");
      const badWidth = (w) => typeof w !== "number" || !(w > 0) || !Number.isFinite(w);
      if (Array.isArray(width)) {
        if (width.length < 2) throw new Error("pathProfile: stroke needs at least two width stops");
        let prev = -Infinity;
        for (const stop of width) {
          if (!Array.isArray(stop) || stop.length !== 2) throw new Error("pathProfile: stroke stop must be a [t, width] pair");
          const [t, w] = stop;
          if (typeof t !== "number" || !(t >= 0 && t <= 1)) throw new Error("pathProfile: stroke stop positions must be within 0 to 1");
          if (!(t > prev)) throw new Error("pathProfile: stroke stop positions must increase");
          if (badWidth(w)) throw new Error("pathProfile: stroke width must be > 0 and finite");
          prev = t;
        }
      } else if (badWidth(width)) throw new Error("pathProfile: stroke width must be > 0 and finite");
      opts = opts ?? {};
      if (typeof opts !== "object" || Array.isArray(opts)) throw new Error("pathProfile: stroke options must be an object");
      for (const key of Object.keys(opts))
        if (key !== "cap" && key !== "join") throw new Error(`pathProfile: stroke has unknown key ${JSON.stringify(key)} — the keys are cap, join`);
      const { cap = "round", join = "round" } = opts;
      if (cap !== "round" && cap !== "butt" && cap !== "square")
        throw new Error(`pathProfile: stroke cap must be "round", "butt" or "square", got ${JSON.stringify(cap)}`);
      if (join !== "round" && join !== "sharp" && join !== "chamfer")
        throw new Error(`pathProfile: stroke join must be "round", "sharp" or "chamfer", got ${JSON.stringify(join)}`);
      const regions = strokeRegions({ start: [s[0], s[1]], segments: segments.slice() }, { width, cap, join });
      if (regions.length === 0) throw new Error("pathProfile: stroke path has no length to outline");
      // A stroke of a connected path is one connected area, so resolution yields one region.
      // Should the resolver ever return more (a numerical sliver split off), keep the one
      // with the largest area — the stroke itself — rather than hand back a list.
      return regions.length === 1 ? regions[0]
        : regions.reduce((best, rg) => (profileArea(rg) > profileArea(best) ? rg : best));
    },
  };
  return api;
}

// Arc-aware sibling of filletPolygon: rounds the corners of a CCW polygon with the SAME
// tangent/centre/sweep math (via cornerArc), but instead of tessellating each arc into
// line facets it emits a canonical ArcContour { start, segments:[{to}|{to,via}], arc:true }
// that carries the arc SYMBOLICALLY. Feed it to prism/extrude (not loft yet): OCCT builds a
// true CIRCLE B-rep edge (exact STEP fillets) while Manifold tessellates the same spec, so
// both kernels agree by construction. `r` is a scalar (every corner) or a per-corner array
// r[] (length === points.length; a 0 or a degenerate corner stays sharp — a plain line).
export function roundedProfile(points, r) {
  const n = points.length;
  if (n < 3) throw new Error("roundedProfile: need at least 3 points");
  const radii = Array.isArray(r) ? r : null;
  if (radii && radii.length !== n)
    throw new Error("roundedProfile: r[] length must match points length");
  if (!radii && !(r >= 0)) throw new Error("roundedProfile: r must be ≥ 0 (or a per-corner r[]); 0 keeps every corner sharp");
  const segments = [];
  let start = null;
  const lineTo = (p) => { if (start === null) start = [p[0], p[1]]; else segments.push({ to: [p[0], p[1]] }); };
  for (let i = 0; i < n; i++) {
    const p1 = points[i];
    const ri = radii ? radii[i] : r;
    const arc = ri > 0 ? cornerArc(points[(i - 1 + n) % n], p1, points[(i + 1) % n], ri) : null;
    if (!arc) { lineTo(p1); continue; }                  // sharp / degenerate corner → plain vertex
    const { a, b, c, rr, dA, a0 } = arc;
    lineTo(a);                                           // straight run into the incoming tangent point
    const mid = a0 + dA / 2;                             // arc midpoint (three-point via — sign/winding-free)
    segments.push({ to: [b[0], b[1]], via: [c[0] + rr * Math.cos(mid), c[1] + rr * Math.sin(mid)] });
  }
  return { start, segments, arc: true };
}

// ── Curve twins of the round *Polygon helpers ────────────────────────────────
// ringSectorProfile / pieProfile / slotProfile / roundedRectProfile trace the SAME
// outline as their *Polygon twins — same start point, same CCW direction, same
// extent — but return a path contour { start, segments } whose arcs are symbolic
// three-point arcs, like roundedProfile's. A point list is exported exactly as it
// was written; a path contour is faceted by the kernel per quality tier (finer at
// export) and becomes true CIRCLE edges on OCCT, so these are the ones to use for
// any curve that shows or fits. The naming rule: *Profile = exact curves,
// *Polygon = straight edges.

const rad = (deg) => (deg * Math.PI) / 180;
const polar = (r, deg) => [r * Math.cos(rad(deg)), r * Math.sin(rad(deg))];
const SEG_EPS = 1e-9;

// Accumulates a contour from `start`, dropping any line that would not move the pen
// (a clamped rounded rect's straight run, a zero-length slot) — a zero-length
// segment is a degenerate edge to every consumer downstream.
function contourFrom(start) {
  const segments = [];
  let cur = start;
  const moves = (p) => Math.hypot(p[0] - cur[0], p[1] - cur[1]) > SEG_EPS;
  const api = {
    line(to) { if (moves(to)) { segments.push({ to }); cur = to; } return api; },
    arc(to, via) { segments.push({ to, via }); cur = to; return api; },
    // Closes explicitly on `start`, so contour-ops' corner walk sees the real last edge.
    close() { api.line(start); return { start, segments }; },
  };
  return api;
}

function checkSweep(name, arcDeg) {
  if (!(arcDeg > 0 && arcDeg < 360))
    throw new Error(`${name}: arcDeg must be between 0 and 360 (exclusive), got ${arcDeg}`);
}

// Annular sector from angle 0 to arcDeg: outer arc CCW, then the inner arc back.
// arcDeg < 360 — a full ring is a region with a hole, so cut an inner cylinder from
// an outer one (or extrude { outer, holes }) instead.
export function ringSectorProfile(innerR, outerR, arcDeg) {
  checkSweep("ringSectorProfile", arcDeg);
  if (innerR === 0) throw new Error("ringSectorProfile: innerR must be > 0 — use pieProfile for a sector from the centre");
  if (!(innerR > 0 && innerR < outerR))
    throw new Error(`ringSectorProfile: innerR must be > 0 and < outerR, got innerR=${innerR}, outerR=${outerR}`);
  return contourFrom([outerR, 0])
    .arc(polar(outerR, arcDeg), polar(outerR, arcDeg / 2))
    .line(polar(innerR, arcDeg))
    .arc([innerR, 0], polar(innerR, arcDeg / 2))
    .close();
}

// Circular sector ("pie slice") from the origin, radius tipR, from angle 0 to arcDeg.
export function pieProfile(tipR, arcDeg) {
  if (!(tipR > 0)) throw new Error(`pieProfile: tipR must be > 0, got ${tipR}`);
  checkSweep("pieProfile", arcDeg);
  return contourFrom([0, 0])
    .line([tipR, 0])
    .arc(polar(tipR, arcDeg), polar(tipR, arcDeg / 2))
    .close();
}

// Stadium slot: two r-radius semicircles whose centres are `length` apart (overall
// length = length + 2r), centred on the origin, long axis along X. length 0 is a circle.
export function slotProfile(length, r) {
  if (!(r > 0)) throw new Error(`slotProfile: r must be > 0, got ${r}`);
  if (!(length >= 0)) throw new Error(`slotProfile: length must be ≥ 0, got ${length}`);
  const hl = length / 2;
  return contourFrom([hl, -r])
    .arc([hl, r], [hl + r, 0])
    .line([-hl, r])
    .arc([-hl, -r], [-hl - r, 0])
    .close();
}

// w × h rectangle centred on the origin with radius-r corners; r is clamped to
// min(w, h)/2 like roundedRectPolygon's (fully clamped, it is a stadium or a circle),
// and r ≤ 0 is the plain rectangle.
export function roundedRectProfile(w, h, r) {
  if (!(w > 0 && h > 0)) throw new Error(`roundedRectProfile: w and h must be > 0, got w=${w}, h=${h}`);
  if (!Number.isFinite(r)) throw new Error(`roundedRectProfile: r must be a finite number (0 for square corners), got ${r}`);
  const hw = w / 2, hh = h / 2;
  const rr = Math.max(0, Math.min(r, Math.min(w, h) / 2));
  if (rr === 0) return contourFrom([hw, -hh]).line([hw, hh]).line([-hw, hh]).line([-hw, -hh]).close();
  const m = rr * (1 - Math.SQRT1_2);   // a corner arc's midpoint sits m in from both edges
  return contourFrom([hw, hh - rr])
    .arc([hw - rr, hh], [hw - m, hh - m])
    .line([-(hw - rr), hh])
    .arc([-hw, hh - rr], [-(hw - m), hh - m])
    .line([-hw, -(hh - rr)])
    .arc([-(hw - rr), -hh], [-(hw - m), -(hh - m)])
    .line([hw - rr, -hh])
    .arc([hw, -(hh - rr)], [hw - m, -(hh - m)])
    .close();
}

const PATTERN_AXIS = { X: [1, 0, 0], Y: [0, 1, 0], Z: [0, 0, 1] };

// `count` copies of `solid` translated by i*step ([dx,dy,dz]) for i in 0..count-1.
// Returns a Solid[] — feed to k.union(...) (features) or s.cutAll(...) (holes).
export function linearPattern(solid, count, step) {
  const out = [];
  for (let i = 0; i < count; i++)
    out.push(solid.clone().translate([step[0] * i, step[1] * i, step[2] * i]));
  return out;
}

// `count` copies spaced angle/count degrees apart around `axis` through `center`.
// rotateCopies:true re-orients each copy to face along the circle; false places it
// at the orbital position with its original orientation (for radially symmetric tools).
export function circularPattern(solid, count, { center = [0, 0, 0], axis = "Z", angle = 360, rotateCopies = true } = {}) {
  const ax = Array.isArray(axis) ? axis : PATTERN_AXIS[axis];
  const out = [];
  for (let i = 0; i < count; i++) {
    const deg = (angle / count) * i;
    const placed = solid.clone().rotate(deg, center, ax);
    if (rotateCopies) { out.push(placed); continue; }
    // cancel the orientation change by counter-rotating about the copy's own centre
    const c = placed.boundingBox().center;
    out.push(placed.rotate(-deg, c, ax));
  }
  return out;
}

// CCW circle of radius r centred at [cx, cy] as a FIXED point list of `segs` vertices
// (default 48), starting at angle 0. The point-list circle: a deliberately faceted
// circle, point math of your own (mapping, indexing), or anything that must stay
// exactly as written. Exported unchanged at every quality tier.
export function circlePolygon(r, center = [0, 0], segs = 48) {
  if (!(r > 0)) throw new Error("circlePolygon: r must be > 0");
  const [cx, cy] = center;
  const pts = [];
  for (let i = 0; i < segs; i++) {
    const a = (2 * Math.PI * i) / segs;
    pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
  }
  return markHelperPoints(pts);
}

// An exact circle of radius r centred at [cx, cy]: a path contour of two three-point
// semicircles, starting at angle 0 like circlePolygon's points. The kernel facets it per
// quality tier (finer at export) and OCCT keeps a true CIRCLE; sweep and offsetPolygon,
// which take point lists, sample it at 48 per circle (contourToPoints) — the density it
// had as a point list. Until partforge 0.132 this returned circlePolygon's 48 points;
// stored parts that did point math on it were migrated to circlePolygon first. A third
// `segs` argument belonged to the point list, so it is refused by name rather than
// silently ignored.
export function circleProfile(r, center = [0, 0], ...rest) {
  if (!(r > 0)) throw new Error("circleProfile: r must be > 0");
  if (rest.length > 0 && rest[0] !== undefined)
    throw new Error("circleProfile: an exact circle takes no segs — use circlePolygon(r, center, segs) for a faceted circle");
  const [cx, cy] = center;
  const start = [cx + r, cy];
  return contourFrom(start)
    .arc([cx - r, cy], [cx, cy + r])
    .arc([cx + r, cy], [cx, cy - r])
    .close();
}

// --- offsetPolygon ---------------------------------------------------------

const OFFSET_EPS = 1e-9;

// Fresh copies, consecutive duplicates dropped, closing point (== first) dropped.
function dedupePoints(points) {
  const out = [];
  for (const p of points) {
    const last = out[out.length - 1];
    if (!last || Math.hypot(p[0] - last[0], p[1] - last[1]) > OFFSET_EPS) out.push([p[0], p[1]]);
  }
  while (out.length > 1 &&
    Math.hypot(out[0][0] - out[out.length - 1][0], out[0][1] - out[out.length - 1][1]) <= OFFSET_EPS) out.pop();
  return out;
}

function polySignedArea(pts) {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x1, y1] = pts[i], [x2, y2] = pts[(i + 1) % pts.length];
    a += x1 * y2 - x2 * y1;
  }
  return a / 2;
}

// True where segments a-b and c-d properly cross. Shared endpoints and collinear
// touches don't count — adjacent edges always share a vertex, and the collinear
// case is degenerate input the dedupe/straight-vertex paths already absorb.
function segmentsCross(a, b, c, d) {
  const orient = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  return orient(a, b, c) * orient(a, b, d) < 0 && orient(c, d, a) * orient(c, d, b) < 0;
}

// True where p lies strictly inside segment a-b (not at either endpoint) —
// a degenerate touch that segmentsCross's proper-crossing test doesn't see.
function pointOnSegment(p, a, b) {
  const cross = (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
  if (Math.abs(cross) > OFFSET_EPS) return false;
  const dot = (p[0] - a[0]) * (b[0] - a[0]) + (p[1] - a[1]) * (b[1] - a[1]);
  const lenSq = (b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2;
  return dot > OFFSET_EPS && dot < lenSq - OFFSET_EPS;
}

// O(n²) simplicity test — trivial at profile point counts (tens to hundreds).
function isSimplePolygon(pts) {
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      if (j === i + 1 || (i === 0 && j === n - 1)) continue;   // adjacent edges share a vertex
      const [a, b] = [pts[i], pts[(i + 1) % n]], [c, d] = [pts[j], pts[(j + 1) % n]];
      if (segmentsCross(a, b, c, d)) return false;
      // A vertex landing exactly on a non-adjacent edge is also a self-touch —
      // e.g. an inset waist pinching two opposite edges together.
      if (pointOnSegment(a, c, d) || pointOnSegment(b, c, d) ||
          pointOnSegment(c, a, b) || pointOnSegment(d, a, b)) return false;
    }
  }
  return true;
}

// Intersection of two infinite lines given as point + unit direction; null if parallel.
function lineIntersect(p, dp, q, dq) {
  const denom = dp[0] * dq[1] - dp[1] * dq[0];
  if (Math.abs(denom) < OFFSET_EPS) return null;
  const t = ((q[0] - p[0]) * dq[1] - (q[1] - p[1]) * dq[0]) / denom;
  return [p[0] + dp[0] * t, p[1] + dp[1] * t];
}

// Offset a profile by `delta` mm: positive grows material outward, negative
// insets. `profile` is a CCW [[x,y],…] point list (either winding accepted,
// output always CCW) or an {outer, holes} region — regions offset as material:
// outer by +delta, holes by −delta, so a +0.2 clearance on a cut region loosens
// the whole cut. Corners where the offset edges diverge fill per `corners`:
// "round" (arc of radius |delta| about the original vertex, `segs` segments —
// the true Minkowski clearance), "chamfer" (the arc's chord), or "sharp" (true
// miter, falling back to chamfer past a miter length of 2·|delta|). Where
// offset edges cross (reflex on outset, convex on inset) they trim to their
// intersection regardless of style. Simple polygon in, simple polygon out:
// a result that self-intersects or vanishes THROWS (greppable errors below)
// rather than returning degenerate geometry — offsets that would split a
// region (dumbbell insets) are out of scope. Pure and deterministic; usable in
// derive() and build() alike. See AUTHORING-PARTS.md "Profiles & patterns".
export function offsetPolygon(profile, delta, opts = {}) {
  const { corners = "round", segs = 8 } = opts;
  // A path contour is sampled to points first (48 per circle), since this offset is a
  // point-list operation; k.shape2d(profile).offset(delta) offsets arcs exactly instead.
  if (isPathContour(profile)) return offsetPolygon(contourToPoints(profile), delta, opts);
  if (profile !== null && typeof profile === "object" && !Array.isArray(profile)) {
    const ring = (c) => (isPathContour(c) ? contourToPoints(c) : c);
    if (!Array.isArray(ring(profile.outer))) throw new Error("offsetPolygon: profile must be a point list, a path contour, or {outer, holes}");
    const region = { outer: offsetPolygon(ring(profile.outer), delta, opts) };
    if (profile.holes) region.holes = profile.holes.map((h) => offsetPolygon(ring(h), -delta, opts));
    return region;
  }
  if (!Array.isArray(profile)) throw new Error("offsetPolygon: profile must be a point list, a path contour, or {outer, holes}");
  if (typeof delta !== "number" || !Number.isFinite(delta)) throw new Error("offsetPolygon: delta must be a finite number");
  if (corners !== "round" && corners !== "chamfer" && corners !== "sharp")
    throw new Error('offsetPolygon: corners must be "round" | "chamfer" | "sharp"');
  for (const p of profile)
    if (!Array.isArray(p) || !Number.isFinite(p[0]) || !Number.isFinite(p[1]))
      throw new Error("offsetPolygon: coordinates must be finite numbers");

  const pts = dedupePoints(profile);
  if (pts.length < 3) throw new Error("offsetPolygon: need at least 3 points");
  if (polySignedArea(pts) < 0) pts.reverse();                     // work in CCW
  if (!isSimplePolygon(pts)) throw new Error("offsetPolygon: input polygon self-intersects");
  if (delta === 0) return markHelperPoints(pts);

  // Each edge i (pts[i] → pts[i+1]): unit direction and endpoints displaced
  // along the outward normal (CCW ⇒ outward = (dy, −dx)).
  const n = pts.length, dir = [], off = [];
  for (let i = 0; i < n; i++) {
    const p = pts[i], q = pts[(i + 1) % n];
    const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
    const d = [(q[0] - p[0]) / len, (q[1] - p[1]) / len];
    const mx = d[1] * delta, my = -d[0] * delta;
    dir.push(d);
    off.push([[p[0] + mx, p[1] + my], [q[0] + mx, q[1] + my]]);
  }

  // Join edge (i−1)'s offset to edge i's offset at each original vertex. Also
  // track each edge's start/end parameter along its own direction: a heavily
  // over-inset edge can be trimmed from both ends past its own start and still
  // trace out a simple-looking (but phantom, reflected) loop — isSimplePolygon
  // only catches crossing segments, not a reversed edge, so that case needs
  // this separate check below.
  const out = [];
  const tStart = new Array(n), tEnd = new Array(n);
  const paramOf = (i, p) => (p[0] - off[i][0][0]) * dir[i][0] + (p[1] - off[i][0][1]) * dir[i][1];
  const join = (prev, i, point) => {
    out.push(point);
    tEnd[prev] = paramOf(prev, point);
    tStart[i] = paramOf(i, point);
  };
  for (let i = 0; i < n; i++) {
    const prev = (i + n - 1) % n, V = pts[i];
    const endPrev = off[prev][1], startNext = off[i][0];
    const cross = dir[prev][0] * dir[i][1] - dir[prev][1] * dir[i][0];

    if (Math.abs(cross) < OFFSET_EPS) { join(prev, i, endPrev); continue; }   // straight vertex

    if (cross * delta < 0) {                                             // offset edges cross → trim
      const m = lineIntersect(off[prev][0], dir[prev], off[i][0], dir[i]);
      join(prev, i, m ?? endPrev);
      continue;
    }

    // Offset edges diverge → fill the wedge per style.
    if (corners === "sharp") {
      const m = lineIntersect(off[prev][0], dir[prev], off[i][0], dir[i]);
      if (m && Math.hypot(m[0] - V[0], m[1] - V[1]) <= 2 * Math.abs(delta)) { join(prev, i, m); continue; }
      out.push(endPrev, startNext);                                      // past the miter limit → chamfer
      tEnd[prev] = paramOf(prev, endPrev); tStart[i] = paramOf(i, startNext);
    } else if (corners === "chamfer") {
      out.push(endPrev, startNext);
      tEnd[prev] = paramOf(prev, endPrev); tStart[i] = paramOf(i, startNext);
    } else {                                                             // round: short arc about V
      tEnd[prev] = paramOf(prev, endPrev); tStart[i] = paramOf(i, startNext);
      const a0 = Math.atan2(endPrev[1] - V[1], endPrev[0] - V[0]);
      let dA = Math.atan2(startNext[1] - V[1], startNext[0] - V[0]) - a0;
      while (dA <= -Math.PI) dA += 2 * Math.PI;
      while (dA > Math.PI) dA -= 2 * Math.PI;
      const r = Math.abs(delta);
      for (let s = 0; s <= segs; s++) {
        const a = a0 + (dA * s) / segs;
        out.push([V[0] + r * Math.cos(a), V[1] + r * Math.sin(a)]);
      }
    }
  }

  for (let i = 0; i < n; i++)
    if (tEnd[i] < tStart[i] - OFFSET_EPS) throw new Error("offsetPolygon: offset collapses the polygon");

  const cleaned = dedupePoints(out);
  if (cleaned.length < 3 || polySignedArea(cleaned) <= OFFSET_EPS)
    throw new Error("offsetPolygon: offset collapses the polygon");
  if (!isSimplePolygon(cleaned))
    throw new Error("offsetPolygon: offset result self-intersects (reduce |delta| or simplify the profile)");
  return markHelperPoints(cleaned);
}

// The 2-D editing surface (transforms, corner ops, queries, cleanup, validation) lives in
// contour-ops.js; re-exported here so `partforge/geometry` stays the single import surface.
export { translateProfile, rotateProfile, scaleProfile, mirrorProfile,
  filletProfile, chamferProfile, profileCorners,
  profileLength, profilePointAt, profileTangentAt, profileNearestPoint,
  profileBounds, profileArea, profileContains,
  simplifyProfile, validateProfile } from "./contour-ops.js";

// Sheet parts (laser-cut flat stock): the sheetPart() wrapper, the joinery helpers and
// the drawing ↔ world converters. Plain JS over the contour IR — not kernel ops, so
// they add nothing to the kernel contract's op lists.
export { sheetPart } from "../sheet/part.js";
export { routedPart } from "../sheet/routed.js";
export { fingers, tabs, tSlots, sheetPanel, matchingSlots, fingerBox, printedTab, sheetHole, JOINERY_SCREWS } from "../sheet/joinery.js";
export { sheetToWorld, worldToSheet } from "../sheet/pose.js";

// Flat procedural patterns: seeded points in an outline, and the rounded holes of a Voronoi
// or honeycomb web with a set rib width. Pure, and returned as ordinary points and contours.
export { scatterPoints, voronoiHoles } from "./flat-patterns.js";

// Reads a numeric data file, the source behind `k.data`. Pure, no kernel: a script or a
// host checks a file with it before a part declares it.
export { parseDataFile } from "./data-format.js";

// Rotation converters: degrees/radians, Euler angles <-> frame-style rotate steps, and
// applying steps to a Solid. Plain JS (the Solid's `rotate` is the only op they call).
export { deg, rad, euler, toEuler, applyRotation } from "./rotations.js";

// The ray through a spot on a photo, from the camera that took it: how a part's build turns
// lines traced on a photo into directions in mm.
export { photoRay } from "./photo-camera.js";

// A k.implicit node's field as a point function (x, y, z) => mm — what the kinematics
// domain's grip closes on for a shape beyond its plain closed forms. Pure JS over the
// implicit engine's evaluator (no mesher, no native core). This is deliberate, not a
// layering slip: it puts ~128 KB of engine source (grammar, ir, contact, textures, the
// expr parser, interval, program) in every part module's graph on both threads, because a
// synchronous (x, y, z) => mm callable from `derive` cannot load it lazily.
export { implicitDistance } from "./implicit/distance.js";
