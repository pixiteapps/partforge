// Geometry-free build execution. Two consumers share one Proxy implementation:
//
//  • createProbeKernel() — records op NAMES so ../backend-select.js's
//    detectBackend() can route a part to OCCT when it uses Solid.shell.
//  • createValidatingProbe() — additionally checks op names against the kernel
//    contract's op lists and routes options-form calls through the same op-options
//    normalizers the real backends use, so partforge/lint can catch a bad call in
//    microseconds instead of after a WASM boot.
//
// Catch-all proxies (rather than a hand-listed allowlist) mean new kernel/solid
// methods never have to be mirrored here — the probe can't drift out of sync with
// the real backends. (That drift previously broke the panel's relevance dimming
// when the build-step vocabulary was added but not taught to the probe.) The
// validating probe DOES need an allowlist, so it takes one from kernel.js's op
// lists, which test/kernel-contract.test.js pins to both backend implementations.
import {
  KERNEL_OPS, KERNEL_OPTIONAL_OPS,
  SOLID_OPS, SOLID_OPTIONAL_OPS, SHAPE2D_OPS, ROUTED_CAD_OPS,
} from "./kernel.js";
import { KERNEL_OP_SPECS, SOLID_OP_SPECS, isPlainOptions } from "./op-options.js";
import { createCage, isCage } from "./subdiv/cage.js";
import { readStrokes } from "./subdiv/stroke-read.js";
import { meshKey } from "./surface-mesh.js";
import { isHelperPoints } from "./helper-points.js";
import { createDryRunData } from "./data-store.js";

// The probe hands out TWO chainable handles: k.shape2d()/k.text2d() yield a Shape2D
// handle (whose extrude/revolve yield the Solid handle), everything else yields the
// Solid handle. The split lets lint and routing distinguish handle-specific ops:
// `Shape2D.fillet` is shared pure JS, `Solid.fillet` starts mesh-native and may
// request a runtime OCCT fallback, and `Solid.shell` probe-routes up front.
// Handle-level VALIDATION stays deliberately permissive (one union allowlist for
// both handle kinds), so the split can never false-positive on an error rule.
const KERNEL_ALLOWED = new Set([...KERNEL_OPS, ...KERNEL_OPTIONAL_OPS]);
const SOLID_ALLOWED = new Set([...SOLID_OPS, ...SOLID_OPTIONAL_OPS, ...SHAPE2D_OPS]);

// Kernel ops whose result is a Shape2D, and Shape2D ops whose result is a Solid —
// the only two places the probe's handle kind changes.
const SHAPE2D_YIELDING_KERNEL_OPS = new Set(["shape2d", "text2d", "vector2d"]);
const SOLID_YIELDING_SHAPE2D_OPS = new Set(["extrude", "revolve"]);

export const MAX_PROBE_OPS = 100000;

// Kernel ops that take a profile, and where a point list sits in their argument:
// options form `{ points }` / `{ profile }`, or the first positional argument (k.shape2d
// has only that). Lint's sampled-curve-profile note reads the point rings found there.
const PROFILE_OPTION = { prism: "points", extrude: "profile", shape2d: null };

// The point rings in a profile argument: a point list, or the outer and hole rings of
// an {outer, holes} region or an array of them. A path contour, a Shape2D or a ring a
// partforge helper marked (helper-points.js) is not one. Never throws: the argument is
// the author's data, and a throwing getter only means nothing is recorded.
const isPointRing = (r) => Array.isArray(r) && Array.isArray(r[0]) && typeof r[0][0] === "number" && !isHelperPoints(r);
function pointRings(x, skip) {
  try {
    if (x === null || typeof x !== "object" || skip(x)) return [];
    if (Array.isArray(x) && isPointRing(x)) return [x];
    const out = [];
    for (const rg of Array.isArray(x) ? x : [x]) {
      if (rg === null || typeof rg !== "object" || Array.isArray(rg) || skip(rg)) continue;
      if (isPointRing(rg.outer)) out.push(rg.outer);
      if (Array.isArray(rg.holes)) for (const h of rg.holes) if (isPointRing(h)) out.push(h);
    }
    return out;
  } catch { return []; }
}

// The probe's solid handle answers `_hash` with this string (every other `_` key stays
// undefined), so a solid-shaped check such as the implicit grammar's `solidRef` accepts
// it, as it accepts a real solid. JSON never sees it: the handle has no own keys.
export const PROBE_SOLID_HASH = "probe-solid";

// Kernel ops whose spec may hold a solid as DATA (an implicit `solid` leaf). The JSON
// copy in `args` writes such a solid as `{}`, as it writes an object the author typed, so
// the validating probe also records where each probe solid sat (`solids`, key paths).
const SOLID_IN_SPEC_OPS = new Set(["implicit", "implicitFrames"]);
const MAX_SPEC_DEPTH = 64;

// Thrown to unwind a runaway build. Never escapes runValidatingProbe.
export class ProbeRunawayError extends Error {
  constructor(message) { super(message); this.name = "ProbeRunawayError"; }
}

// Shared proxy construction. `onCall(scope, op, args)` observes every op; queries
// return realistic dummy values the build may read, and `onQuery(scope, op)` hears
// each one — every answer in the three query tables below is FABRICATED (a unit
// box, area 1, contains() always false, …), so a build that read one and then threw
// may only have believed the placeholder (lint's build-throws reads this). `data` (the Map
// resolveData returns) is what k.data reads; without it k.data refuses (DATA_IN_DRY_RUN),
// and onQuery hears the refusal, since a build that swallows it goes on without its data.
function makeProbe(onCall, onQuery = () => {}, data = undefined) {
  const solidQueries = {
    boundingBox: () => ({ min: [0, 0, 0], max: [1, 1, 1], center: [0.5, 0.5, 0.5], size: [1, 1, 1] }),
    volume: () => 1,
    toMesh: () => ({ positions: new Float32Array(9), normals: new Float32Array(9), triangles: 1, edges: new Float32Array(0) }),
    toSTL: () => new ArrayBuffer(0),
    toIndexedMesh: () => ({ positions: new Float32Array(9), indices: new Uint32Array(3) }),
  };
  // Solid's optional mesh-topology queries return numbers/booleans, not a handle.
  Object.assign(solidQueries, { genus: () => 0, isEmpty: () => false });
  // Shape2D ops that return DATA rather than another Shape2D. Without an entry here an
  // op falls through to the chaining branch and hands back the Shape2D handle itself,
  // so ordinary array/number use of the result (`.corners().map(…)`, `.area() * 2`)
  // was recorded as an unknown Shape2D op and failed lint as `unknown-solid-op`.
  // `regions()` returns live Shape2Ds, so its dummy is an array holding the handle.
  // The dummy region is a unit square in the contour IR (closed: last point = first).
  const square = [[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]];
  const shape2dQueries = {
    ...solidQueries,
    isEmpty: () => false,
    area: () => 1,
    boundingBox: () => ({ min: [0, 0], max: [1, 1], center: [0.5, 0.5], size: [1, 1] }),
    toRegions: () => [{ outer: square.map((p) => [...p]), holes: [] }],
    simple: () => ({ outer: square.map((p) => [...p]), holes: [] }),
    toContours: () => [{ outer: { start: [0, 0], segments: square.slice(1).map((p) => ({ to: [...p] })) }, holes: [] }],
    corners: () => [0, 1, 2, 3].map((i) => ({
      index: i, position: i, point: [...square[i]], interiorAngleDeg: 90, convex: true, segTypes: ["line", "line"],
    })),
    contains: () => false,
    distanceTo: () => ({ distance: 1, a: [0, 0], b: [1, 0], overlap: false }),
    regions: () => [shape2d],
  };
  const kernelQueries = {
    toSTEP: () => Promise.resolve(new ArrayBuffer(0)),
    cleanup: () => {},
    // A REAL cage (plain data, no geometry), so a build can read its faces back
    // (c.centroid(…), c.faces(…)) and get the numbers the real build will. k.subdiv then
    // chains to the solid handle like any factory op.
    cage: (opts) => createCage(opts),
    data: createDryRunData(data, () => onQuery("kernel", "data")),
  };
  // Not fabricated: cleanup answers nothing a build could act on, cage answers for real, and
  // data either answers for real or refuses (and reports that itself, above).
  const NOT_FABRICATED = new Set(["cleanup", "cage", "data"]);

  // `ignore` keeps the proxy from masquerading as a thenable/internal/serializable
  // handle: symbols, `then` (so it's never await-unwrapped), `_`-prefixed internals,
  // and `toJSON` all resolve to undefined rather than a chainable op. `toJSON` matters
  // because a handle nested inside an options object (the normal calling convention,
  // e.g. `k.extrude({ profile: someShape, h: 5 })`) isn't caught by the `describe()`
  // identity check below — that only sees the top-level options object, not the
  // nested handle — so `JSON.stringify` walks into it and probes for `toJSON` per the
  // spec. Without this, that probe would be recorded as a real op and then flagged as
  // an unknown one.
  const ignore = (key) => typeof key !== "string" || key === "then" || key === "toJSON" || key[0] === "_";

  // A query (boundingBox, volume, toMesh, …) must count against `onCall`'s ceiling
  // exactly like any other op — returning `queries[key]` directly here used to let
  // every query bypass the counter entirely, so a query-only loop (`for(;;)
  // s.volume()`) never tripped MAX_PROBE_OPS and hung forever. Wrap it the same
  // way as the chaining branch below: observe the call, then run the real query.
  // `routeFor(op)` picks which handle an op's result chains to — resolved at call
  // time so the three proxies can reference each other despite declaration order.
  const opProxy = (queries, scope, routeFor) => new Proxy({}, {
    get(_t, key) {
      if (key === "_hash" && scope === "solid") return PROBE_SOLID_HASH;
      if (ignore(key)) return undefined;
      if (key in queries) {
        return (...args) => {
          onCall(scope, key, args);
          if (!NOT_FABRICATED.has(key)) onQuery(scope, key);
          return queries[key](...args);
        };
      }
      return (...args) => { onCall(scope, key, args); return routeFor(key); };
    },
  });

  const proxy = opProxy(solidQueries, "solid", () => proxy);   // a solid handle: every op chains back to itself
  const shape2d = opProxy(shape2dQueries, "shape2d",
    (key) => (SOLID_YIELDING_SHAPE2D_OPS.has(key) ? proxy : shape2d));
  const kernel = opProxy(kernelQueries, "kernel",             // factory ops (cylinder/box/prism/…) return a solid
    (key) => (SHAPE2D_YIELDING_KERNEL_OPS.has(key) ? shape2d : proxy));
  return { kernel, proxy, shape2d };
}

const CAD_OPS = new Set(ROUTED_CAD_OPS);

export function createProbeKernel({ data } = {}) {
  const used = new Set();       // every op name, any handle kind
  const solidUsed = new Set();  // ops recorded on kernel/Solid handles only — the
                                // routing set: Shape2D.fillet must not look like Solid.fillet
  const cadCalls = [];          // Probe-routed Solid ops WITH args (currently shell).
  let refused = false;          // k.data refused a read, whether or not the build let the error out
  const onQuery = (scope, op) => { if (scope === "kernel" && op === "data") refused = true; };
  const { kernel } = makeProbe((scope, key, args) => {
    used.add(key);
    if (scope !== "shape2d") {
      solidUsed.add(key);
      if (CAD_OPS.has(key)) cadCalls.push({ op: key, args });
    }
  }, onQuery, data);
  return { kernel, used, solidUsed, cadCalls, dataRefused: () => refused };
}

export function createValidatingProbe({ maxOps = MAX_PROBE_OPS, data } = {}) {
  const calls = [];
  const issues = [];
  const used = new Set();
  const solidUsed = new Set();  // same split as createProbeKernel: non-Shape2D-handle ops
  const queried = [];           // fabricated data queries read (and k.data refusals), as "scope.op", first-read order;
                                // runValidatingProbe empties it before each build/probe call
  const profiles = [];          // { op, ring }: point rings handed to a profile op, by reference
                                // (runValidatingProbe moves them out per sub-part build)
  let count = 0;
  let solidProxy = null;
  let shape2dProxy = null;
  // Whether some op was handed a FUNCTION (an edge selector, a per-point callback),
  // directly or inside a plain options object or array. The probe never calls one, so
  // whatever it reads is invisible to the read recorder (collide/untrusted-reads.js).
  const seen = { fnArg: false, dataRefused: false };
  const hasFn = (a, depth = 0) => {
    if (typeof a === "function") return true;
    if (isCage(a)) return false; // a frozen object of methods, but data: its state is recorded
    if (depth > 4 || a === null || typeof a !== "object" || a === solidProxy || a === shape2dProxy) return false;
    if (Array.isArray(a)) return a.some((x) => hasFn(x, depth + 1));
    if (Object.getPrototypeOf(a) !== Object.prototype) return false;
    return Object.values(a).some((x) => hasFn(x, depth + 1));
  };

  // Args are recorded as strings so two probe runs can be compared for determinism.
  // Each chainable handle is a single shared object, so identity is enough to spot it —
  // and checking identity FIRST matters, because JSON.stringify would trip its traps.
  const describe = (a) => {
    if (a === solidProxy) return "<solid>";
    if (a === shape2dProxy) return "<shape2d>";
    if (typeof a === "function") return "<fn>";
    if (isCage(a)) return `<cage ${JSON.stringify(a.snapshot())}>`; // its state, so an edit shows
    try { return JSON.stringify(a) ?? String(a); } catch { return "<unserializable>"; }
  };

  // The key paths of the probe solid inside a plain-data spec, in walk order. `above`
  // holds the objects on the current path, so a cycle (`a.x = a`) is skipped, not walked
  // until the depth cap (two self-references would double the walk at every level).
  const solidPaths = (a, path = [], out = [], depth = 0, above = new Set()) => {
    if (a === solidProxy) { out.push(path); return out; }
    if (depth > MAX_SPEC_DEPTH || a === null || typeof a !== "object" || a === shape2dProxy || isCage(a) || above.has(a)) return out;
    above.add(a);
    if (Array.isArray(a)) a.forEach((x, i) => solidPaths(x, [...path, i], out, depth + 1, above));
    else if (Object.getPrototypeOf(a) === Object.prototype) {
      for (const [key, x] of Object.entries(a)) solidPaths(x, [...path, key], out, depth + 1, above);
    }
    above.delete(a);
    return out;
  };

  const onCall = (scope, op, args) => {
    if (++count > maxOps) throw new ProbeRunawayError(`build exceeded ${maxOps} kernel operations`);
    used.add(op);
    if (scope !== "shape2d") solidUsed.add(op);
    const allowed = scope === "kernel" ? KERNEL_ALLOWED : SOLID_ALLOWED;
    if (!allowed.has(op)) issues.push({ kind: "unknown-op", scope, op });
    // Validate ONLY the options form — the normative rule (KERNEL-CONTRACT.md
    // "Calling convention") is that a call is options form when it receives exactly
    // one plain-object argument. Legacy positional calls have no options contract to
    // check against. We run `toArgs` (key + required validation) but never the spec's
    // separate `check` hook: `check` inspects real geometry (revolve's calls
    // boundingBox() on its profile), which is meaningless against a proxy.
    const specs = scope === "kernel" ? KERNEL_OP_SPECS : SOLID_OP_SPECS;
    if (specs[op] && args.length === 1 && isPlainOptions(args[0])) {
      try { specs[op].toArgs(args[0]); }
      catch (e) { issues.push({ kind: "invalid-options", scope, op, message: e?.message || String(e) }); }
    }
    // `fn: true` marks a call handed a function (JSON drops one inside an options object,
    // so `args` alone cannot tell `fillet({ r, edges: fn })` from `fillet({ r })`).
    const fn = args.some((a) => hasFn(a));
    if (fn) seen.fnArg = true;
    if (scope === "kernel" && op in PROFILE_OPTION && args.length > 0) {
      const key = PROFILE_OPTION[op];
      const isHandle = (a) => a === solidProxy || a === shape2dProxy;
      const arg = key && args.length === 1 && isPlainOptions(args[0]) ? args[0][key] : args[0];
      for (const ring of pointRings(arg, isHandle)) profiles.push({ op, ring });
    }
    const solids = scope === "kernel" && SOLID_IN_SPEC_OPS.has(op) && args.length === 1 && args[0] !== solidProxy ? solidPaths(args[0]) : [];
    calls.push({ scope, op, args: op === "mesh" && scope === "kernel" ? [`<mesh ${meshKey(args[0])}>`] : args.map(describe), ...(fn ? { fn: true } : {}), ...(solids.length ? { solids } : {}) });
    // A cage and its strokes are real data here, so read them as the build does: a malformed
    // `detail` throws its own message. `strokesOnPosed` marks strokes that would be placed on
    // a cage skin() already posed, for lint's subdiv-strokes-need-on.
    if (scope === "kernel" && op === "subdiv" && args.length > 1 && isCage(args[0])) {
      const strokes = readStrokes(args[1], args[0].snapshot());
      if (strokes && !strokes.on && args[0].skinned) calls.at(-1).strokesOnPosed = true;
    }
  };

  const onQuery = (scope, op) => {
    if (scope === "kernel" && op === "data") seen.dataRefused = true;
    const name = `${scope === "shape2d" ? "Shape2D" : scope === "kernel" ? "k" : "Solid"}.${op}()`;
    if (!queried.includes(name)) queried.push(name);
  };
  const { kernel, proxy, shape2d } = makeProbe(onCall, onQuery, data);
  solidProxy = proxy;
  shape2dProxy = shape2d;
  return { kernel, calls, issues, used, solidUsed, queried, profiles, passedFunction: () => seen.fnArg, dataRefused: () => seen.dataRefused };
}

/**
 * Execute every sub-part's build() — and every declared probe (`part.probes`,
 * same (k, p, d) contract, see oracle/measure.js) — against a validating probe.
 * Never throws: a build error becomes an entry in `throws` (probe entries land
 * in `probeThrows`), a runaway sets `runaway`. Each entry carries `queried`: the
 * fabricated data queries THAT call read before it threw (tracked per call, so one
 * sub-part's reads never excuse another's throw). `pointProfiles` lists the point rings
 * each sub-part's build handed to k.prism / k.extrude / k.shape2d ({ subpart, op, ring },
 * ring by reference); a declared probe's are not kept. Each throw entry's `code` is the
 * thrown error's: DATA_IN_DRY_RUN marks a call that needed k.data, which a dry run refuses
 * unless `data` (the Map resolveData returns) holds the name.
 */
export function runValidatingProbe(part, p, d, { maxOps = MAX_PROBE_OPS, data } = {}) {
  const probe = createValidatingProbe({ maxOps, data });
  const throws = [];
  const probeThrows = [];
  const pointProfiles = [];
  let runaway = false;
  const run = (fn, onThrow) => {
    probe.queried.length = 0;
    try {
      fn(probe.kernel, p, d);
    } catch (e) {
      if (e instanceof ProbeRunawayError) { runaway = true; return false; }
      onThrow({ message: e?.message || String(e), queried: [...probe.queried], code: e?.code });
    }
    return true;
  };
  for (const [name, sp] of Object.entries(part?.parts ?? {})) {
    if (typeof sp?.build !== "function") continue; // no-buildable-parts already reports this
    const ok = run(sp.build, (thrown) => throws.push({ subpart: name, ...thrown }));
    for (const entry of probe.profiles.splice(0)) pointProfiles.push({ subpart: name, ...entry });
    if (!ok) break;
  }
  if (!runaway) {
    for (const [name, fn] of Object.entries(part?.probes ?? {})) {
      if (typeof fn !== "function") continue; // invalid-probes already reports this
      const ok = run(fn, (thrown) => probeThrows.push({ probe: name, ...thrown }));
      probe.profiles.length = 0;
      if (!ok) break;
    }
  }
  return { calls: probe.calls, issues: probe.issues, used: probe.used, solidUsed: probe.solidUsed, throws, probeThrows, pointProfiles, runaway };
}
