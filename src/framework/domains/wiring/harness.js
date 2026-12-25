// harness(): the cables of a part, routed by name through the points that hold them. A port is
// a connector (a cable starts or ends there), a clip holds a cable on its way, and a run is one
// cable's path through them. Each point rides on a frame (a limb's joint, or the part itself),
// so a run follows whatever moves its pieces. Called in `derive`; pure maths, no geometry.
// Spec 2026-11-20-lines-rope-and-cable-design.md.
//
// A run is a list of segments. Between points on one piece it is FIXED (fixed.js), solved in
// that piece's own coordinates and only then moved into the part's, so a joint that turns the
// piece cannot change the run's length by even a bit of rounding. Between two pieces the cable
// needs a CROSSING (crossing.js), which says how it takes up the motion. A crossing leaves one
// holding clip and arrives at the next along their directions; a wrap, whose spiral can only
// arrive along the tangent, reports a clip that points another way as a kink.
//
// A clip does one of two jobs, told apart by `dir`. With one it HOLDS the cable, which has to
// pass straight through it, so it belongs on a straight part of the run. Without one it is a
// BEND POINT: the corner of the path, which the cable rounds on the inside at `minBend`. The
// cable never reaches a corner (it passes r · (sec(turn / 2) - 1) inside it, millimetres), so
// a holding clip placed at one would hold air: its kink says so.
//
// A port with `access` also has a line of its own, "access:<port>": the straight room its plug
// needs to be pushed on and pulled off. It is no cable, only a line so that a `lines`
// entry and `lineContacts` can find the piece that stands in the plug's way.
import { resolveFrames, xformPoint, xformDir } from "../../geometry/xform.js";
import { worseLimit } from "../../lines/read.js";
import { failer, isObj, show, vec3, unit, num } from "./check.js";
import { checkCrossing, solveCrossing } from "./crossing.js";
import { pieceOf } from "./frame-tree.js";
import { filletPolyline, legsOf, angleBetween } from "./fixed.js";

/** How far a cable may meet a clip or a connector off its direction before it is a kink, degrees. */
export const KINK_LIMIT_DEG = 5;
// A fillet is made at exactly its limit, so a limit is compared with room for rounding.
const REL_TOL = 1e-9;
const SAME = 1e-9; // mm
// Where an access line starts, off the port: at the port itself its tube would touch the
// piece the connector sits in, and every port would read as a contact.
const ACCESS_GAP = 0.1; // mm

const fail = failer("harness");
const r3 = (v) => { const x = Math.round(v * 1000) / 1000; return x === 0 ? 0 : x; };
const quote = JSON.stringify;
const onto = (M, q, f = xformPoint) => { const o = [0, 0, 0]; f(o, M, q[0], q[1], q[2]); return [o[0] + 0, o[1] + 0, o[2] + 0]; };

/** The entries of a `{ name: … }` block, each name and entry checked. A name keys a line or a handle point, so it holds no ".". */
function entries(block, field) {
  if (!isObj(block)) fail(field, `must be a { name: … } object, got ${show(block)}`);
  return Object.entries(block).map(([name, e]) => {
    const at = `${field}.${name}`;
    if (name === "__proto__") fail(at, `${quote(name)} cannot be a name`); // an object keyed by it would lose the entry
    if (!name || name.includes(".")) fail(at, `a name must be non-empty with no ".", got ${show(name)}`);
    if (!isObj(e)) fail(at, `must be an object, got ${show(e)}`);
    return [name, e, at];
  });
}

/** `harness`'s second argument as one `{ name: frame }` object: frames, a posed limb (its `.frames`), or a list of them, later ones winning. */
function framesOf(arg) {
  if (arg == null) return {};
  if (Array.isArray(arg)) return Object.assign({}, ...arg.map(framesOf));
  if (!isObj(arg)) fail("frames", "must be a { name: frame } object, a posed limb, or an array of them");
  return isObj(arg.frames) ? arg.frames : arg;
}

function resolve(frames) {
  for (const [name, f] of Object.entries(frames)) if (!isObj(f)) fail(`frames.${name}`, `must be { parent?, at, rotate? }, got ${show(f)}`);
  try { return resolveFrames(frames); } catch (e) {
    // a bad parent already names its field ("frames.arm.elbow.parent: …"); a bad rotate names
    // no frame at all, so find the one that fails on its own
    const [, field, msg] = /^(frames\..*?): (.*)$/s.exec(e.message) ?? [];
    if (field) fail(field, msg);
    for (const [name, f] of Object.entries(frames)) {
      try { resolveFrames({ [name]: { ...f, parent: null } }); } catch (own) { fail(`frames.${name}`, own.message); }
    }
    return fail("frames", e.message);
  }
}

const limit = (what, value, max, unit, ok) => ({ what, value, limit: max, unit, ok });

/**
 * `cables`: `{ name: { d, minBend, minBendMoving?, maxTwist? } }`, the numbers on the cable's
 *   data sheet: diameter and least centreline bend radius (mm) at rest and while flexing
 *   (default `minBend`), and the most twist (degrees per metre).
 * `ports`: `{ name: { frame?, at, dir, access?, accessD? } }`: connectors. `dir` points out of
 *   the connector along its cable; `access` is the straight run a mating plug needs there, mm,
 *   and `accessD` the plug's diameter, by default that of the thickest cable on the port.
 * `clips`: `{ name: { frame?, at, dir? } }`. With `dir`, the way the cable goes through (either
 *   way round), a clip that holds the cable: put it on a straight part. Without, a bend point:
 *   put it at the corner, which the cable rounds on the inside.
 * `runs`: `{ name: { cable, path } }`, `path` naming ports and clips in order, with a crossing
 *   (`serviceLoop(…)`, `throughBore(…)`, `wrap(…)`) between two holding clips, or ports, that
 *   move against each other.
 * `frames`: what the points' `frame` names: `{ name: frame }`, a posed limb, or a list of them.
 */
export function harness(def, frames) {
  if (!isObj(def)) fail("", "takes { cables, ports, clips, runs }");
  const tree = framesOf(frames), world = resolve(tree);

  const cables = new Map();
  for (const [name, c, at] of entries(def.cables, "cables")) {
    const d = num(fail, `${at}.d`, c.d, { positive: true });
    const bend = (key) => {
      const r = num(fail, `${at}.${key}`, c[key], { positive: true });
      if (r < d / 2) fail(`${at}.${key}`, `must be at least half the cable's d (${show(d / 2)}), got ${show(r)}: the cable would fold through itself`);
      return r;
    };
    const minBend = bend("minBend");
    cables.set(name, {
      d, minBend,
      minBendMoving: c.minBendMoving == null ? minBend : bend("minBendMoving"),
      maxTwist: c.maxTwist == null ? null : num(fail, `${at}.maxTwist`, c.maxTwist, { positive: true }),
    });
  }

  /** A frame's transform into the part, null for the part itself. */
  const placeOf = (frame, field) => {
    if (frame == null) return null;
    if (typeof frame !== "string") fail(field, `must be a frame's name, got ${show(frame)}`);
    if (!world.has(frame)) fail(field, `unknown frame ${quote(frame)} (${world.size ? `there are: ${[...world.keys()].map(quote).join(", ")}` : "pass the frames, or the posed limb, as harness's second argument"})`);
    const M = world.get(frame).world;
    if (!M.every(Number.isFinite)) fail(field, `frame ${quote(frame)} is not placed by finite numbers`);
    return M;
  };

  // Ports and clips by name: `at` and `dir` in the point's own frame, `M` that frame in the
  // part's coordinates (null on the part itself).
  const points = new Map();
  const point = (kind, name, q, at) => {
    const frame = q.frame ?? null;
    const M = placeOf(frame, `${at}.frame`);
    const p = { kind, name, frame, M, at: vec3(fail, `${at}.at`, q.at), dir: null };
    if (kind === "port" || q.dir != null) p.dir = unit(fail, `${at}.dir`, q.dir);
    if (kind === "port") for (const key of ["access", "accessD"]) p[key] = q[key] == null ? null : num(fail, `${at}.${key}`, q[key], { positive: true });
    points.set(name, p);
  };
  for (const [name, q, at] of entries(def.ports ?? {}, "ports")) point("port", name, q, at);
  for (const [name, q, at] of entries(def.clips ?? {}, "clips")) {
    if (points.has(name)) fail(at, `${quote(name)} is also a port; a path could not tell them apart`);
    point("clip", name, q, at);
  }

  const runs = new Map();
  for (const [name, r, at] of entries(def.runs, "runs")) {
    if (name.includes(":")) fail(at, `a run's name may not contain ":", got ${show(name)}: "access:<port>" names a port's access line`);
    if (typeof r.cable !== "string" || !cables.has(r.cable)) fail(`${at}.cable`, `no cable is named ${show(r.cable)}`);
    runs.set(name, solveRun(r, at, cables.get(r.cable), points, placeOf, (frame) => tree[frame].parent));
  }

  const accesses = new Map();
  for (const p of points.values()) if (p.kind === "port" && p.access != null) accesses.set(`access:${p.name}`, accessLine(p, runs));

  return {
    /** Each run's centreline at this pose, keyed by the run's name, and `access:<port>` for each port with `access`; plain JSON, fresh arrays each call. */
    lineInfo() {
      const lines = {};
      for (const [name, r] of runs) {
        lines[name] = {
          mode: "slack", d: r.cable.d, closed: false, length: r.length,
          bendRatio: r.bendRatio, minBendRatio: null,
          minBend: r.minBend, minBendLimit: r.minBendLimit,
          limits: r.limits.map((l) => ({ ...l })), points: r.points.map((q) => q.slice()),
        };
      }
      for (const [name, a] of accesses) {
        lines[name] = {
          mode: "slack", d: a.d, closed: false, length: a.length,
          bendRatio: null, minBendRatio: null, minBend: null, minBendLimit: null,
          limits: [], points: a.points.map((q) => q.slice()),
        };
      }
      return { kind: "partforge.lines", lines };
    },
    /** What each cable is doing at this pose, plain JSON (a probe can return it unchanged). */
    report() {
      const out = {};
      for (const [name, r] of runs) {
        out[name] = {
          cable: r.cableName, length: r3(r.length), minBend: r.minBend == null ? null : r3(r.minBend),
          segments: r.segments.map((s) => ({ from: s.from, to: s.to, ...structuredClone(s.report) })),
          kink: r.kink == null ? null : { ...r.kink },
          limits: r.limits.map((l) => ({ ...l })),
        };
      }
      return { runs: out };
    },
    /** A handle point per port and clip, in part coordinates. A bend point's is at the corner, not on the cable. */
    handleInfo() {
      const pts = {};
      for (const p of points.values()) pts[p.name] = inPart(p, p.at);
      return { kind: "partforge.points", points: pts, axes: {}, lines: [] };
    },
    /** The harness as declared, for lint: `at` and `dir` (a unit vector) in the port's own frame, a crossing in a path by its declared fields. */
    harnessInfo() {
      const ports = {}, out = {};
      for (const p of points.values()) if (p.kind === "port") ports[p.name] = { frame: p.frame, at: p.at.slice(), dir: p.dir.slice(), access: p.access, accessD: p.accessD };
      for (const [name, r] of runs) out[name] = { cable: r.cableName, path: r.path.map((q) => (typeof q === "string" ? q : structuredClone(q))) };
      return { kind: "partforge.harness", ports, runs: out };
    },
  };
}

const inPart = (p, q) => (p.M ? onto(p.M, q) : q.slice());

/** The straight room in front of a port with `access`: `{ d, length, points }`, points in part coordinates. */
function accessLine(p, runs) {
  // a port is only ever first or last in a path
  const on = [...runs.values()].filter((r) => r.path[0] === p.name || r.path[r.path.length - 1] === p.name);
  if (p.accessD == null && !on.length) fail(`ports.${p.name}.accessD`, "no run uses this port, so its access needs the plug's diameter here, mm");
  const points = [ACCESS_GAP, ACCESS_GAP + p.access].map((s) => inPart(p, p.at.map((c, i) => c + s * p.dir[i])));
  if (!points.flat().every(Number.isFinite)) fail(`ports.${p.name}.access`, "its end is too far away to calculate with");
  return { d: p.accessD ?? Math.max(...on.map((r) => r.cable.d)), length: p.access, points };
}

/**
 * One run at this pose: `{ cable, cableName, path, segments, points, length, minBend,
 * minBendLimit, bendRatio, kink, limits }`. `minBend` and `minBendLimit` are those of the
 * segment nearest its own limit (or furthest past it): a crossing flexes, so it is held to
 * `minBendMoving` where a fixed stretch is held to `minBend`.
 */
function solveRun(r, field, cable, points, placeOf, parentOf) {
  if (!Array.isArray(r.path) || r.path.length < 2) fail(`${field}.path`, `must list at least two ports or clips, got ${show(r.path)}`);
  const at = (i) => `${field}.path[${i}]`;
  const last = r.path.length - 1;
  const path = [], stretches = [{ first: 0, stops: [] }], crossings = [];
  // By index and not by map: a hole in a sparse array must be refused too.
  for (let i = 0; i <= last; i++) {
    const q = r.path[i];
    if (isObj(q) && typeof q.crossing === "string") {
      const failAt = (f, msg) => fail(f ? `${at(i)}.${f}` : at(i), msg);
      const def = checkCrossing(q, failAt);
      if (i === 0 || i === last) failAt("", `a crossing cannot be ${i ? "last" : "first"} in a path; it runs between two clips`);
      if (typeof r.path[i - 1] !== "string") failAt("", "two crossings cannot follow each other; put a clip with a dir between them");
      path.push(def);
      crossings.push({ def, fail: failAt });
      stretches.push({ first: i + 1, stops: [] });
      continue;
    }
    if (typeof q !== "string") fail(at(i), `must be the name of a port or clip, or a crossing, got ${show(q)}`);
    const p = points.get(q);
    if (!p) fail(at(i), `no port or clip is named ${quote(q)}`);
    if (p.kind === "port" && i > 0 && i < last) fail(at(i), `${quote(q)} is a port, and a cable can only start or end at one; use a clip to hold it on its way`);
    const { stops } = stretches[stretches.length - 1];
    const before = stops[stops.length - 1];
    if (before && before.frame !== p.frame) {
      const on = (s) => (s.frame == null ? "the part" : `frame ${quote(s.frame)}`);
      fail(at(i), `${quote(q)} rides on ${on(p)} and ${quote(before.name)} on ${on(before)} — put a crossing (serviceLoop, throughBore, wrap) between them`);
    }
    if (before && Math.hypot(p.at[0] - before.at[0], p.at[1] - before.at[1], p.at[2] - before.at[2]) <= SAME) {
      fail(at(i), `${quote(q)} is at the same place as ${quote(before.name)}`);
    }
    stops.push(p);
    path.push(q);
  }

  // Fixed stretches and crossings in the order the cable meets them. A lone clip between two
  // crossings is no stretch at all, only the place where one ends and the next begins.
  const segments = [];
  stretches.forEach(({ first, stops }, k) => {
    if (k > 0) {
      const { def, fail: failAt } = crossings[k - 1];
      const before = stretches[k - 1];
      const from = crossingEnd(before.stops, true, at(first - 2)), to = crossingEnd(stops, false, at(first));
      const s = solveCrossing(def, { from, to, cable, resolve: (frame) => placeOf(frame, `${at(first - 1)}.frame`), pieceOf: (frame) => pieceOf(parentOf, frame, from.frame, to.frame), fail: failAt });
      segments.push({ ...s, from: from.name, to: to.name, limit: cable.minBendMoving });
    }
    if (stops.length > 1) segments.push({ ...solveFixed(stops, cable, (i) => at(first + i)), limit: cable.minBend });
  });

  const line = [];
  let length = 0, tight = null, kink = null;
  const others = new Map(); // the limits the crossings add, the worst of each kind
  for (const s of segments) {
    length += s.length;
    line.push(...(line.length ? s.points.slice(1) : s.points)); // a segment starts on the point the last one ended at
    if (s.minBend != null && (!tight || s.minBend / s.limit < tight.minBend / tight.limit)) tight = s;
    if (s.kink && (!kink || s.kink.angle > kink.angle)) kink = s.kink;
    for (const l of s.limits ?? []) if (!others.has(l.what) || worseLimit(l, others.get(l.what))) others.set(l.what, l);
  }
  const minBend = tight?.minBend ?? null, minBendLimit = tight?.limit ?? cable.minBend;
  const bendRatio = minBend == null ? null : (2 * minBend) / cable.d;
  // numbers each fine by itself can still overflow together; JSON would write the result as null
  const readings = [length, minBend ?? 0, bendRatio ?? 0, kink?.angle ?? 0, ...[...others.values()].flatMap((l) => [l.value, l.limit]), ...line.flat()];
  if (!readings.every(Number.isFinite)) fail(field, "its points or its cable's numbers are too large to calculate with");
  const limits = [];
  if (minBend != null) limits.push(limit("bend", minBend, minBendLimit, "mm", minBend >= minBendLimit * (1 - REL_TOL)));
  if (kink) limits.push(limit("kink", kink.angle, KINK_LIMIT_DEG, "°", kink.angle <= KINK_LIMIT_DEG));
  limits.push(...others.values());
  return { cable, cableName: r.cable, path, segments, points: line, length, minBend, minBendLimit, bendRatio, kink, limits };
}

/**
 * The point where a crossing leaves a stretch (`leaving`) or arrives at one, in part
 * coordinates, `dir` along the cable's travel. A port has one mouth: the cable leaves it along
 * `dir` and arrives against it. A clip is a hole, passed either way round: its fixed leg on the
 * other side says which, and with no such leg `dir` is taken as it is written.
 */
function crossingEnd(stops, leaving, field) {
  const p = leaving ? stops[stops.length - 1] : stops[0];
  if (!p.dir) fail(field, `clip ${quote(p.name)} has no dir, so it is a bend point and does not hold the cable; a crossing must start and end at a clip with a dir`);
  let sign = 1;
  if (p.kind === "port") sign = leaving ? 1 : -1;
  else if (stops.length > 1) {
    const legs = legsOf(stops.map((s) => s.at)), { u } = leaving ? legs[legs.length - 1] : legs[0];
    if (u[0] * p.dir[0] + u[1] * p.dir[1] + u[2] * p.dir[2] < 0) sign = -1;
  }
  const dir = p.dir.map((c) => sign * c + 0);
  return { name: p.name, frame: p.frame, at: inPart(p, p.at), dir: p.M ? onto(p.M, dir, xformDir) : dir };
}

/** Consecutive points on one piece: legs and fillets in the piece's own coordinates, then placed. `at(i)` names stop i's field. */
function solveFixed(stops, cable, at) {
  const local = stops.map((p) => p.at);
  const { points, length, minRadius } = filletPolyline(local, cable.minBend, (i, needs, has) => {
    const clip = `clip ${quote(stops[i].name)}`;
    if (needs === Infinity) fail(at(i), `the run doubles back on itself at ${clip}`);
    fail(at(i), `a ${r3(cable.minBend)} mm bend does not fit at ${clip} (it needs ${r3(needs)} mm of straight on each side, and has ${r3(has)})`);
  });
  return {
    from: stops[0].name, to: stops[stops.length - 1].name,
    points: points.map((q) => inPart(stops[0], q)), length, minBend: minRadius, kink: worstKink(stops, legsOf(local)),
    report: { kind: "fixed", length: r3(length), minBend: minRadius == null ? null : r3(minRadius) },
  };
}

/**
 * The point whose `dir` the cable meets worst, `{ at, angle }` (degrees, to 0.001), or null
 * when no point has one. A port is an end of the run and has one mouth, which its cable leaves
 * along `dir` and arrives at against it. A holding clip needs the cable straight through it, so
 * it is read against the legs on BOTH sides and the worse one counts; it is a hole, so `dir`
 * may point either way, but one way for both legs. The same run listed backwards therefore
 * reads the same.
 */
function worstKink(stops, legs) {
  let worst = null;
  stops.forEach((p, i) => {
    if (!p.dir) return;
    const off = legs.slice(Math.max(0, i - 1), i + 1).map((l) => (angleBetween(l.u, p.dir) * 180) / Math.PI);
    const along = Math.max(...off), against = 180 - Math.min(...off);
    const angle = r3(p.kind === "clip" ? Math.min(along, against) : i === 0 ? along : against);
    if (!worst || angle > worst.angle) worst = { at: p.name, angle };
  });
  return worst;
}
