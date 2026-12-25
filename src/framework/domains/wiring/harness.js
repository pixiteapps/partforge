// harness(): the cables of a part, routed by name through the points that hold them. A port is
// a connector (a cable starts or ends there), a clip holds a cable on its way, and a run is one
// cable's path through them. Each point rides on a frame (a limb's joint, or the part itself),
// so a run follows whatever moves its pieces. Called in `derive`; pure maths, no geometry.
// Spec 2026-11-20-lines-rope-and-cable-design.md.
//
// A run is a list of segments. Between points on one piece it is FIXED (fixed.js), solved in
// that piece's own coordinates and only then moved into the part's, so a joint that turns the
// piece cannot change the run's length by even a bit of rounding. Between two pieces the cable
// needs a crossing, which says how it takes up the motion.
import { resolveFrames, xformPoint } from "../../geometry/xform.js";
import { failer, isObj, vec3, unit, num } from "./check.js";
import { filletPolyline, legsOf, angleBetween } from "./fixed.js";

/** How far a cable may meet a clip or a connector off its direction before it is a kink, degrees. */
export const KINK_LIMIT_DEG = 5;
// A fillet is made at exactly its limit, so a limit is compared with room for rounding.
const REL_TOL = 1e-9;
const SAME = 1e-9; // mm

const fail = failer("harness");
const r3 = (v) => { const x = Math.round(v * 1000) / 1000; return x === 0 ? 0 : x; };
const quote = JSON.stringify;
const onto = (M, q) => { const o = [0, 0, 0]; xformPoint(o, M, q[0], q[1], q[2]); return [o[0] + 0, o[1] + 0, o[2] + 0]; };

/** The entries of a `{ name: … }` block, each name and entry checked. A name keys a line or a handle point, so it holds no ".". */
function entries(block, field) {
  if (!isObj(block)) fail(field, `must be a { name: … } object, got ${quote(block)}`);
  return Object.entries(block).map(([name, e]) => {
    const at = `${field}.${name}`;
    if (!name || name.includes(".")) fail(at, `a name must be non-empty with no ".", got ${quote(name)}`);
    if (!isObj(e)) fail(at, `must be an object, got ${quote(e)}`);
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

function resolve(arg) {
  const frames = framesOf(arg);
  // its messages already start with the frame's own field ("frames.arm.elbow.parent: …")
  try { return resolveFrames(frames); } catch (e) { return fail("", e.message); }
}

const limit = (what, value, max, unit, ok) => ({ what, value, limit: max, unit, ok });

/**
 * `cables`: `{ name: { d, minBend, minBendMoving?, maxTwist? } }`, the numbers on the cable's
 *   data sheet: diameter and least centreline bend radius (mm) at rest and while flexing
 *   (default `minBend`), and the most twist (degrees per metre).
 * `ports`: `{ name: { frame?, at, dir, access? } }`: connectors. `dir` points out of the
 *   connector along its cable; `access` is the straight run a mating plug needs there, mm.
 * `clips`: `{ name: { frame?, at, dir? } }`. `dir` is the way the cable goes through.
 * `runs`: `{ name: { cable, path } }`, `path` naming ports and clips in order.
 * `frames`: what the points' `frame` names: `{ name: frame }`, a posed limb, or a list of them.
 */
export function harness(def, frames) {
  if (!isObj(def)) fail("", "takes { cables, ports, clips, runs }");
  const world = resolve(frames);

  const cables = new Map();
  for (const [name, c, at] of entries(def.cables, "cables")) {
    const minBend = num(fail, `${at}.minBend`, c.minBend, { positive: true });
    cables.set(name, {
      d: num(fail, `${at}.d`, c.d, { positive: true }),
      minBend,
      minBendMoving: c.minBendMoving == null ? minBend : num(fail, `${at}.minBendMoving`, c.minBendMoving, { positive: true }),
      maxTwist: c.maxTwist == null ? null : num(fail, `${at}.maxTwist`, c.maxTwist, { positive: true }),
    });
  }

  // Ports and clips by name: `at` and `dir` in the point's own frame, `M` that frame in the
  // part's coordinates (null on the part itself).
  const points = new Map();
  const point = (kind, name, q, at) => {
    const frame = q.frame ?? null;
    let M = null;
    if (frame != null) {
      if (typeof frame !== "string") fail(`${at}.frame`, `must be a frame's name, got ${quote(frame)}`);
      if (!world.has(frame)) fail(`${at}.frame`, `unknown frame ${quote(frame)} (${world.size ? `there are: ${[...world.keys()].map(quote).join(", ")}` : "pass the frames, or the posed limb, as harness's second argument"})`);
      M = world.get(frame).world;
      if (!M.every(Number.isFinite)) fail(`${at}.frame`, `frame ${quote(frame)} is not placed by finite numbers`);
    }
    const p = { kind, name, frame, M, at: vec3(fail, `${at}.at`, q.at), dir: null };
    if (kind === "port" || q.dir != null) p.dir = unit(fail, `${at}.dir`, q.dir);
    if (kind === "port") p.access = q.access == null ? null : num(fail, `${at}.access`, q.access, { positive: true });
    points.set(name, p);
  };
  for (const [name, q, at] of entries(def.ports ?? {}, "ports")) point("port", name, q, at);
  for (const [name, q, at] of entries(def.clips ?? {}, "clips")) {
    if (points.has(name)) fail(at, `${quote(name)} is also a port; a path could not tell them apart`);
    point("clip", name, q, at);
  }

  const runs = new Map();
  for (const [name, r, at] of entries(def.runs, "runs")) {
    if (typeof r.cable !== "string" || !cables.has(r.cable)) fail(`${at}.cable`, `no cable is named ${quote(r.cable)}`);
    runs.set(name, solveRun(r, at, cables.get(r.cable), points));
  }

  return {
    /** Each run's centreline at this pose, keyed by the run's name; plain JSON, fresh arrays each call. */
    lineInfo() {
      const lines = {};
      for (const [name, r] of runs) {
        lines[name] = {
          mode: "slack", d: r.cable.d, closed: false, length: r.length,
          bendRatio: r.minBend == null ? null : (2 * r.minBend) / r.cable.d, minBendRatio: null,
          minBend: r.minBend, minBendLimit: r.cable.minBend,
          limits: r.limits.map((l) => ({ ...l })), points: r.points.map((q) => q.slice()),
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
          segments: r.segments.map(({ kind, from, to, length, minBend }) => ({ kind, from, to, length: r3(length), minBend: minBend == null ? null : r3(minBend) })),
          kink: r.kink == null ? null : { ...r.kink },
          limits: r.limits.map((l) => ({ ...l })),
        };
      }
      return { runs: out };
    },
    /** A handle point per port and clip, in part coordinates. */
    handleInfo() {
      const pts = {};
      for (const p of points.values()) pts[p.name] = inPart(p, p.at);
      return { kind: "partforge.points", points: pts, axes: {}, lines: [] };
    },
    /** The harness as declared, for lint: `at` and `dir` (a unit vector) in the port's own frame, a crossing in a path by its declared fields. */
    harnessInfo() {
      const ports = {}, out = {};
      for (const p of points.values()) if (p.kind === "port") ports[p.name] = { frame: p.frame, at: p.at.slice(), dir: p.dir.slice(), access: p.access };
      for (const [name, r] of runs) out[name] = { cable: r.cableName, path: r.path.map((q) => (typeof q === "string" ? q : { ...q })) };
      return { kind: "partforge.harness", ports, runs: out };
    },
  };
}

const inPart = (p, q) => (p.M ? onto(p.M, q) : q.slice());

/** One run at this pose: `{ cable, cableName, path, segments, points, length, minBend, kink, limits }`. */
function solveRun(r, field, cable, points) {
  const { path } = r;
  if (!Array.isArray(path) || path.length < 2) fail(`${field}.path`, `must list at least two ports or clips, got ${quote(path)}`);
  const at = (i) => `${field}.path[${i}]`;
  // By index and not by map: a hole in a sparse array must be refused too.
  const stops = [];
  for (let i = 0; i < path.length; i++) {
    const q = path[i];
    if (isObj(q) && typeof q.crossing === "string") fail(at(i), `unknown crossing ${quote(q.crossing)}`);
    if (typeof q !== "string") fail(at(i), `must be the name of a port or clip, or a crossing, got ${quote(q)}`);
    const p = points.get(q);
    if (!p) fail(at(i), `no port or clip is named ${quote(q)}`);
    if (p.kind === "port" && i > 0 && i < path.length - 1) fail(at(i), `${quote(q)} is a port, and a cable can only start or end at one; use a clip to hold it on its way`);
    const before = stops[i - 1];
    if (before && before.frame !== p.frame) {
      const on = (s) => (s.frame == null ? "the part" : `frame ${quote(s.frame)}`);
      fail(at(i), `${quote(q)} rides on ${on(p)} and ${quote(before.name)} on ${on(before)} — put a crossing (serviceLoop, throughBore, wrap) between them`);
    }
    if (before && Math.hypot(p.at[0] - before.at[0], p.at[1] - before.at[1], p.at[2] - before.at[2]) <= SAME) {
      fail(at(i), `${quote(q)} is at the same place as ${quote(before.name)}`);
    }
    stops.push(p);
  }

  const fixed = solveFixed(stops, cable, at);
  const segments = [fixed];
  const { length, minBend, kink } = fixed;
  const limits = [];
  if (minBend != null) limits.push(limit("bend", minBend, cable.minBend, "mm", minBend >= cable.minBend * (1 - REL_TOL)));
  if (kink) limits.push(limit("kink", kink.angle, KINK_LIMIT_DEG, "°", kink.angle <= KINK_LIMIT_DEG));
  return { cable, cableName: r.cable, path: [...path], segments, points: fixed.points, length, minBend, kink, limits };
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
    kind: "fixed", from: stops[0].name, to: stops[stops.length - 1].name,
    points: points.map((q) => inPart(stops[0], q)), length, minBend: minRadius, kink: worstKink(stops, legsOf(local)),
  };
}

/**
 * The point whose `dir` the cable meets worst, `{ at, angle }` (degrees, to 0.001), or null
 * when no point has one. The cable is read on the leg arriving at the point (leaving it, at the
 * first): a corner after the clip is a bend, which has its own limit. A clip is a hole, read
 * whichever way round is nearer; a port has one mouth, which its cable leaves along `dir` and
 * arrives at against it.
 */
function worstKink(stops, legs) {
  let worst = null;
  stops.forEach((p, i) => {
    if (!p.dir) return;
    const off = (angleBetween(legs[Math.max(0, i - 1)].u, p.dir) * 180) / Math.PI;
    const angle = r3(p.kind === "clip" ? Math.min(off, 180 - off) : i === 0 ? off : 180 - off);
    if (!worst || angle > worst.angle) worst = { at: p.name, angle };
  });
  return worst;
}
