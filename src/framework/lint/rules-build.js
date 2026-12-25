// Group 3 — how the build uses the kernel, discovered by executing build() against
// the validating probe with no geometry kernel. Every error in this group already
// throws at runtime; the value is reaching it in microseconds, before a WASM boot.
import { err, note, warn } from "./finding.js";
import { ROUTED_CAD_OPS } from "../geometry/kernel.js";
import { MAX_PROBE_OPS } from "../geometry/probe.js";

// fillet/chamfer are implemented on the mesh backend now (mesh-fillet.js), so a
// pinned-Manifold part may use them; only the still-unimplemented ops error here.
const OCCT_ONLY = new Set(ROUTED_CAD_OPS);
const unique = (xs) => [...new Set(xs)];

// A throw after the call read a query the probe answers with a placeholder
// (contains() always false, boundingBox() a unit box, area()/volume() 1, …) proves
// nothing: the build may only have believed the placeholder — a part that scans
// contains() to place ribs finds none and throws its own guard, then builds fine on
// a real kernel. That is a NOTE (seen, never gating load, measure or --strict), the
// way rules that cannot evaluate something stand down rather than guess. A throw
// with no such read is the build's own logic and stays an error.
const STUB_HINT = (queried) =>
  `Nothing to fix if the part builds on a real kernel. Before throwing, this call read ${queried.join(", ")}, and with no kernel attached those answers are placeholders (Shape2D.contains() is always false, boundingBox() a unit box, area() and volume() 1), so a guard that depends on them can fire here and nowhere else. A genuine fault still surfaces when the real build runs.`;
const stubbedThrow = (rule, what, message, queried, path) =>
  note(rule, `${what} threw after reading ${queried.join(", ")}, so it could not be evaluated geometry-free: ${message}`,
    STUB_HINT(queried), path);

// A point list of SAMPLED_CURVE_MIN_POINTS or more whose consecutive turns are nearly all
// gentle (at least SAMPLED_CURVE_SHARE of them under SAMPLED_CURVE_MAX_TURN_DEG) is a
// curve the author sampled by hand: its facets are built and exported exactly as
// written. A polygon with real corners (a star turns ~100° at every tip) stays below the
// share; partforge's own point helpers mark their output and are never recorded
// (geometry/helper-points.js). Turns are taken round the closed ring, ignoring repeated
// points, so an explicitly closed list reads the same as an open one. A turn under
// SAMPLED_CURVE_STRAIGHT_DEG is a straight continuation, not a gentle turn, and is left
// out of the share: a straight side split into many collinear points is no curve.
const SAMPLED_CURVE_MIN_POINTS = 48;
const SAMPLED_CURVE_MAX_TURN_DEG = 15;
const SAMPLED_CURVE_STRAIGHT_DEG = 0.5;
const SAMPLED_CURVE_SHARE = 0.8;
function isSampledCurve(ring) {
  if (ring.length < SAMPLED_CURVE_MIN_POINTS) return false;
  const pts = [];
  for (const q of ring) {
    if (!Array.isArray(q) || !Number.isFinite(q[0]) || !Number.isFinite(q[1])) return false;
    const last = pts[pts.length - 1];
    if (!last || last[0] !== q[0] || last[1] !== q[1]) pts.push(q);
  }
  while (pts.length > 1 && pts[0][0] === pts[pts.length - 1][0] && pts[0][1] === pts[pts.length - 1][1]) pts.pop();
  const n = pts.length;
  if (n < 3) return false;
  const maxTurn = (SAMPLED_CURVE_MAX_TURN_DEG * Math.PI) / 180;
  const straight = (SAMPLED_CURVE_STRAIGHT_DEG * Math.PI) / 180;
  let gentle = 0, turning = 0;
  for (let i = 0; i < n; i++) {
    const [ax, ay] = pts[(i - 1 + n) % n], [bx, by] = pts[i], [cx, cy] = pts[(i + 1) % n];
    const turn = Math.abs(Math.atan2((bx - ax) * (cy - by) - (by - ay) * (cx - bx), (bx - ax) * (cx - bx) + (by - ay) * (cy - by)));
    if (turn < straight) continue;
    turning++;
    if (turn < maxTurn) gentle++;
  }
  return gentle > 0 && gentle >= SAMPLED_CURVE_SHARE * turning;
}

// k.data refuses on a kernel that has no data files, which lint's never has: nothing for the
// author to fix. By code, as the error may come from another copy of errors.js.
const refusedData = ({ code }) => code === "DATA_IN_DRY_RUN";

export const BUILD_RULES = [
  {
    id: "derive-throws",
    run: ({ deriveError }) => (deriveError ? [
      err("derive-throws", `derive(p) threw: ${deriveError}`,
        "derive(p) must return derived values for any parameter set the defaults allow — fix the error so it does not throw. As written, the app is left spinning with no geometry: resolveParams's catch reports the failure but no build ever runs.",
        "derive"),
    ] : []),
  },
  {
    id: "unknown-kernel-op",
    run: ({ probe }) => unique(probe().issues
      .filter((i) => i.kind === "unknown-op" && i.scope === "kernel").map((i) => i.op))
      .map((op) => err("unknown-kernel-op", `\`k.${op}(…)\` is not a kernel operation`,
        `Remove the call or correct the name — see the kernel op table in docs/AUTHORING-PARTS.md for the full list.`,
        "parts")),
  },
  {
    id: "unknown-solid-op",
    run: ({ probe }) => unique(probe().issues
      .filter((i) => i.kind === "unknown-op" && i.scope !== "kernel").map((i) => i.op))
      .map((op) => err("unknown-solid-op", `\`.${op}(…)\` is not a Solid or Shape2D method`,
        `Remove the call or correct the name — see the Solid and Shape2D method tables in docs/AUTHORING-PARTS.md.`,
        "parts")),
  },
  {
    id: "invalid-op-options",
    run: ({ probe }) => unique(probe().issues
      .filter((i) => i.kind === "invalid-options").map((i) => i.message))
      .map((message) => err("invalid-op-options", message,
        "Correct the options object to match the op's documented keys — the message above names the offending key or the missing required one.",
        "parts")),
  },
  {
    id: "build-throws",
    run: ({ probe }) => probe().throws.filter((t) => !refusedData(t)).map(({ subpart, message, queried }) => (queried.length
      ? stubbedThrow("build-throws", `sub-part "${subpart}"`, message, queried, `parts.${subpart}.build`)
      : err("build-throws", `sub-part "${subpart}" threw during a geometry-free build: ${message}`,
        "Fix the error in build(). This was raised with no kernel attached, so it is a fault in the build's own logic (bad arithmetic, a missing param, a null dereference) rather than a geometry failure.",
        `parts.${subpart}.build`))),
  },
  {
    // Same class of fault as build-throws, located at the probe. A throwing
    // probe degrades at runtime to `{ error }` in the measure report rather
    // than crashing anything — this rule is what makes it loud anyway.
    id: "probe-throws",
    run: ({ probe }) => probe().probeThrows.filter((t) => !refusedData(t)).map(({ probe: name, message }) =>
      err("probe-throws", `probe "${name}" threw during a geometry-free run: ${message}`,
        "Fix the error in the probe function. This was raised with no kernel attached, so it is a fault in the probe's own logic (bad arithmetic, a missing param, a null dereference) rather than a geometry failure — at runtime it would report `{ error }` instead of a measurement.",
        `probes.${name}`)),
  },
  {
    // A note, never an error or a warning: a sampled curve builds and prints as
    // written; pathProfile only draws it better. One per sub-part, its first such list.
    id: "sampled-curve-profile",
    run: ({ probe }) => {
      const noted = new Map();
      for (const { subpart, op, ring } of probe().pointProfiles ?? []) {
        if (!noted.has(subpart) && isSampledCurve(ring)) noted.set(subpart, { op, n: ring.length });
      }
      return [...noted].map(([subpart, { op, n }]) => note("sampled-curve-profile",
        `sub-part "${subpart}" passes a hand-sampled curve (${n} points) to k.${op}. Draw it with pathProfile: arcTo, smoothTo or spiralTo keep the curve smooth, and stroke(width) gives a centreline a width.`,
        "Nothing is broken: the points build and export exactly as written, facets included. A pathProfile contour carries the curve itself, so the kernel facets it finely at export. Points from partforge's own helpers (circlePolygon, offsetPolygon, …) are not reported.",
        `parts.${subpart}.build`, "sampled-curve-profile"));
    },
  },
  {
    id: "manifold-backend-uses-occt-op",
    run: ({ part, probe }) => {
      if (part?.meta?.backend !== "manifold") return [];
      // solidUsed, not used: a Shape2D method with the same name as a routed Solid
      // op is still backend-identical pure JS and is fine under pinned Manifold.
      return [...probe().solidUsed].filter((op) => OCCT_ONLY.has(op))
        .map((op) => err("manifold-backend-uses-occt-op",
          `\`meta.backend\` pins Manifold, but the build calls \`${op}\`, which only OCCT implements`,
          `Remove \`meta.backend: "manifold"\` and let the probe route this part to OCCT, or replace \`${op}\` with a mesh-friendly construction — as written the build throws KernelCapabilityError.`,
          "meta.backend"));
    },
  },
  {
    id: "build-runaway",
    run: ({ probe }) => (probe().runaway ? [
      err("build-runaway", `the build exceeded ${MAX_PROBE_OPS} kernel operations`,
        "A loop in build() is not terminating, or a count parameter is far larger than intended. Bound the loop, or reduce the governing parameter.",
        "parts"),
    ] : []),
  },
  {
    id: "nondeterministic-build",
    run: ({ probe, probeAgain }) => {
      const a = probe();
      if (a.runaway || a.throws.length > 0 || a.probeThrows.length > 0) return []; // an aborted run can't be compared
      const b = probeAgain();
      if (b.runaway || b.throws.length > 0 || b.probeThrows.length > 0) return [];
      if (JSON.stringify(a.calls) === JSON.stringify(b.calls)) return [];
      return [warn("nondeterministic-build",
        "two builds with identical parameters produced different kernel calls",
        "build() must be a pure function of (k, p, d). Remove Math.random(), Date/clock reads, and module-level mutable state — the preview kernel memoizes geometry by content hash, so an impure build silently returns stale geometry.",
        "parts", "impure-build-stale-preview")];
    },
  },
];
