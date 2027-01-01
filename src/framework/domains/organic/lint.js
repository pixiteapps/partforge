// The organic domain's lint rules: geometry-free checks over the k.implicit and
// k.implicitFrames specs the validating probe records (probe.js keeps each call's
// arguments as JSON, and a spec is plain data, so it parses back whole). Specs are judged
// at the lint params, i.e. the default pose.
//
// A `solid` leaf's solid is the one part of a spec that is not data: the JSON copy writes
// it as `{}`. The probe also records where each probe solid sat (`call.solids`), and only
// there does lint put back a stand-in solid. A `{}` the author wrote stays `{}` and gets
// the grammar's "must be a solid". The stand-in has no mesh, so the spec lowers with
// `hasProbeMesh` (ir.js): a rule that would evaluate the field or predict its cost skips
// that part of its check.
//
// Imports: lint/finding.js and nothing else from lint (the registry rule), and only the
// engine's pure modules — never implicit/index.js, which loads the mesher and native core.
import { err, note, warn } from "../../lint/finding.js";
import { MESH_NATIVE_OPS, ROUTED_CAD_OPS, meshNativeOpsText } from "../../geometry/kernel.js";
import { validateSpec } from "../../geometry/implicit/grammar.js";
import { lowerSpec } from "../../geometry/implicit/ir.js";
import { PROBE_SOLID_HASH } from "../../geometry/probe.js";
import { IMPLICIT_DEFAULTS } from "../../geometry/implicit/compile.js";
import { choosePreviewEdge } from "../../geometry/implicit/preview-edge.js";
import { compileExprSource, evalExprScalar } from "../../geometry/implicit/expr-lower.js";

const SPEC_OPS = new Set(["implicit", "implicitFrames"]);
const ROUTED = new Set(ROUTED_CAD_OPS);

// A 1×1 stand-in for each image a spec names: lowering needs pixels, and lint has none.
const STUB_IMAGE = Object.freeze({ width: 1, height: 1, data: Uint16Array.of(0), digest: "lint-stub" });

/** Every image name a spec reads: `textures` maps on expr-bearing nodes, and texture detail. */
function imageNamesIn(value, out = new Set()) {
  if (Array.isArray(value)) { for (const v of value) imageNamesIn(v, out); return out; }
  if (!value || typeof value !== "object") return out;
  if (value.kind === "texture" && typeof value.image === "string") out.add(value.image);
  if (value.textures && typeof value.textures === "object") {
    for (const t of Object.values(value.textures)) if (typeof t?.image === "string") out.add(t.image);
  }
  for (const v of Object.values(value)) imageNamesIn(v, out);
  return out;
}

// A stand-in for a probe solid: solid-shaped for the grammar, with no mesh to read.
const PROBE_SOLID = Object.freeze({
  _hash: PROBE_SOLID_HASH,
  toMesh: () => { throw new Error("lint: a probe solid has no mesh"); },
});
const noField = () => null;

/** Puts the stand-in back at each recorded solid path of a parsed spec. */
function restoreSolids(spec, paths = []) {
  for (const path of paths) {
    if (path.length === 0) continue;
    let at = spec;
    for (const key of path.slice(0, -1)) at = at?.[key];
    if (at && typeof at === "object") at[path[path.length - 1]] = PROBE_SOLID;
  }
  return spec;
}

/**
 * The distinct recorded specs, each compiled once: `{ op, spec, compiled, error }`, where
 * `error` is the ImplicitSpecError / ImplicitSizeError the build would throw. Image names
 * are checked only against a static `images` object (a function's result depends on
 * params); every named image is then lowered from a stub.
 */
const memo = new WeakMap();
export function implicitCalls({ part, probe }) {
  const run = probe();
  if (memo.has(run)) return memo.get(run);
  const known = typeof part?.images === "function" ? null
    : new Set(part?.images && typeof part.images === "object" ? Object.keys(part.images) : []);
  const seen = new Set(), out = [];
  for (const call of run.calls) {
    if (call.scope !== "kernel" || !SPEC_OPS.has(call.op)) continue;
    // The same JSON with and without a probe solid is two different specs.
    const key = call.solids ? `${call.args[0]}\u0000${JSON.stringify(call.solids)}` : call.args[0];
    if (seen.has(key)) continue;
    seen.add(key);
    let spec;
    try { spec = JSON.parse(call.args[0]); } catch { continue; }
    if (!spec || typeof spec !== "object") continue;
    restoreSolids(spec, call.solids);
    let compiled = null, error = null;
    try {
      validateSpec(spec, { imageNames: known });
      const images = new Map([...imageNamesIn(spec)].map((name) => [name, STUB_IMAGE]));
      compiled = lowerSpec(spec, { images, meshFieldOf: noField });
    } catch (e) {
      if (e?.code !== "IMPLICIT_SPEC" && e?.code !== "IMPLICIT_SIZE") throw e;
      error = e;
    }
    out.push({ op: call.op, spec, compiled, error });
  }
  memo.set(run, out);
  return out;
}

const compiledCalls = (ctx) => implicitCalls(ctx).filter((c) => c.compiled && c.op === "implicit");
const mm = (v) => `${v.toFixed(2)} mm`;
// The straight-line gap between two axis-aligned boxes ({min, max}), 0 when they overlap.
const boxGap = (a, b) => Math.sqrt([0, 1, 2].reduce((s, i) => {
  const d = Math.max(0, a.min[i] - b.max[i], b.min[i] - a.max[i]);
  return s + d * d;
}, 0));

// Kinds a sharp-edged CAD model is made of; any other kind (a sphere, a warp, offset,
// onion, displace, expr, contact) is what k.implicit is for. A `solid` leaf counts as CAD:
// a solid joined to others by sharp booleans (or alone) is what k.union and k.cut build
// exactly, so meshing it again through a field only loses detail.
const CAD_KINDS = new Set(["box", "cylinder", "halfspace", "union", "intersect", "subtract", "mirror", "repeat", "solid"]);
/** Every node of a raw spec tree, through `root`, `children` and `child`. */
function* specNodes(node) {
  if (!node || typeof node !== "object") return;
  yield node;
  for (const c of node.children ?? []) yield* specNodes(c);
  if (node.child) yield* specNodes(node.child);
}
/** `[node, path]` for every node of a raw spec tree, paths as the engine writes them. */
function* specPaths(node, path = "root") {
  if (!node || typeof node !== "object") return;
  yield [node, path];
  for (const [i, c] of (node.children ?? []).entries()) yield* specPaths(c, `${path}.children[${i}]`);
  if (node.child) yield* specPaths(node.child, `${path}.child`);
}

// The lipschitz spot check: N³ lattice points across the expr's box, a central difference
// at each, and the RANK-th largest gradient norm (a kink — abs, max — can spike a few
// differences above the true bound). At most MAX_EXPRS formulas per lint run.
const LATTICE = 8, RANK = 5, MAX_EXPRS = 8, SLACK = 1.1;
function sampledSlope(L, [lo, hi]) {
  const h = 1e-3 * Math.hypot(...hi.map((v, a) => v - lo[a]));
  const f = (x, y, z) => evalExprScalar(L, x, y, z, [], null);
  const norms = [];
  for (let i = 0; i < LATTICE; i++) for (let j = 0; j < LATTICE; j++) for (let k = 0; k < LATTICE; k++) {
    const [x, y, z] = [i, j, k].map((t, a) => lo[a] + ((t + 0.5) / LATTICE) * (hi[a] - lo[a]));
    const g = [f(x + h, y, z) - f(x - h, y, z), f(x, y + h, z) - f(x, y - h, z), f(x, y, z + h) - f(x, y, z - h)];
    const n = Math.hypot(...g) / (2 * h);
    if (Number.isFinite(n)) norms.push(n);
  }
  norms.sort((a, b) => b - a);
  return norms[Math.min(RANK, norms.length) - 1] ?? 0;
}

const plainCsg = (spec) => !(spec.detail?.length) && [...specNodes(spec.root)].every((n) =>
  CAD_KINDS.has(n.kind) && !n.round && !(n.k > 0));

// The fillet/chamfer ops whose function selector only OCCT can run.
const FN_SELECTOR_OPS = new Set(["fillet", "chamfer"]);

/**
 * The mesh-native ops the build calls (MESH_NATIVE_OPS order). k.implicit counts by a
 * recorded spec, as it always has (a call whose argument is no spec object is the build's
 * own error); k.subdiv by any kernel call.
 */
function meshNativeOps(ctx) {
  const kernelOps = new Set(ctx.probe().calls.filter((c) => c.scope === "kernel").map((c) => c.op));
  return [...MESH_NATIVE_OPS].filter((op) => (op === "implicit"
    ? implicitCalls(ctx).some((c) => c.op === "implicit")
    : kernelOps.has(op)));
}

/** implicit-needs-manifold's routing half: an OCCT pin, or an unpinned shell. */
function routing(ctx, ops) {
  // A Manifold pin wins over a shell's routing (manifold-backend-uses-occt-op reports
  // the shell), so only an OCCT pin or an unpinned shell lands the op on OCCT.
  if (ctx.part?.meta?.backend === "manifold") return [];
  const pinned = ctx.part?.meta?.backend === "occt";
  const routed = [...ctx.probe().solidUsed].filter((op) => ROUTED.has(op));
  if (!pinned && routed.length === 0) return [];
  const cause = pinned ? "meta.backend pins OCCT" : `\`${routed.join("`, `")}\` routes the part to OCCT`;
  return [err("implicit-needs-manifold",
    `the build calls ${ops}, which only the Manifold backend can build, but ${cause}`,
    pinned
      ? `Remove \`meta.backend: "occt"\` (or set it to "manifold"): the OCCT build throws on ${ops}.`
      : `Build the OCCT-only feature in a separate part, or replace it with a mesh-friendly construction: the OCCT build throws on ${ops}.`,
    "meta.backend")];
}

export const ORGANIC_LINT_RULES = [
  {
    id: "implicit-spec-invalid",
    run: (ctx) => implicitCalls(ctx).filter((c) => c.error).map((c) => err("implicit-spec-invalid",
      `k.${c.op} spec is invalid: ${c.error.message.replace(/^implicit: /, "")}`,
      "Fix the spec as the message says — the build throws the same error. docs/domains/organic.md has the node reference.",
      "parts")),
  },
  {
    id: "implicit-needs-manifold",
    run: (ctx) => {
      // k.implicit and k.subdiv alike (MESH_NATIVE_OPS); the messages name the ones used.
      const used = meshNativeOps(ctx);
      if (used.length === 0) return [];
      const ops = meshNativeOpsText(used);
      // A fillet or chamfer with a function selector needs OCCT whatever the pin says:
      // the mesh backend throws NEEDS_OCCT on it, and the CLI, STL and 3MF then build the
      // whole part on OCCT, where the mesh-native op throws. (A fallback over an edge class
      // the mesh fillet cannot blend is geometry, which lint cannot see.)
      const fnOps = [...new Set(ctx.probe().calls
        .filter((c) => c.fn && c.scope !== "shape2d" && FN_SELECTOR_OPS.has(c.op)).map((c) => c.op))];
      const selectors = fnOps.length === 0 ? [] : [err("implicit-needs-manifold",
        `the build calls ${ops}, which only the Manifold backend can build, but \`${fnOps.join("`, `")}\` with a function selector needs OCCT`,
        "Use an object selector ({ dir }, { inPlane, at }, { near }) so it runs on Manifold: measure, STL and 3MF build the whole part on one backend. See ERROR-PATTERNS.md#implicit-with-occt-fallback.",
        "parts")];
      return [...selectors, ...routing(ctx, ops)];
    },
  },
  {
    // The probe reads a k.subdiv call's strokes as the build does (a malformed one throws
    // there: build-throws) and marks the call when they would sit on a cage skin() posed.
    id: "subdiv-strokes-need-on",
    run: (ctx) => (ctx.probe().calls.some((c) => c.strokesOnPosed) ? [warn("subdiv-strokes-need-on",
      "the strokes are placed on the posed cage, so they slide over the skin as it moves; pass the unposed cage as `on`",
      "Build the cage in a function, call it once more without skin(), and pass that: k.subdiv(posed, { on: rest, detail }). See ERROR-PATTERNS.md#subdiv-strokes-need-on.",
      "parts")] : []),
  },
  {
    id: "implicit-thin-feature",
    run: (ctx) => compiledCalls(ctx).flatMap(({ spec, compiled }) => {
      // The automatic preview grid comes from a cost prediction over the field, which a
      // probe solid does not have: with one, only a declared `preview` is judged.
      const preview = spec.preview ?? (compiled.hasProbeMesh ? null : choosePreviewEdge(compiled));
      const tiers = [
        ...(preview == null ? [] : [["preview", preview]]),
        ["print", spec.resolution ?? IMPLICIT_DEFAULTS.resolution],
      ].filter(([, edge]) => compiled.thin < 2 * edge);
      if (tiers.length === 0) return [];
      const grids = tiers.map(([tier, edge]) => `the ${tier} grid (${mm(edge)})`).join(" and ");
      return [warn("implicit-thin-feature",
        `k.implicit: the thinnest feature (${mm(compiled.thin)}) is under 2 cells of ${grids} at the default pose — it may break up or grow handles`,
        "Give the thin feature its own k.implicit with a finer `preview` and `resolution`, unioned on (the guide's nail pattern), or thicken it. See ERROR-PATTERNS.md#implicit-thin-feature.",
        "parts")];
    }),
  },
  {
    id: "implicit-blend-eats-child",
    run: (ctx) => compiledCalls(ctx).flatMap(({ spec, compiled }) => {
      const { nodes } = compiled.ir, out = [];
      for (const n of nodes) {
        if (!["union", "intersect", "subtract"].includes(n.kind) || !(n.k > 0) || !n.path) continue;
        // A damped blend of n children moves a surface by up to 0.854k · (1 − 1/√n) (k/4 for
        // two), and with two children it is within 0.011k of the plain blend, so two warn alike.
        // The relaxed k/4 threshold is a heuristic for three or more pieces melting together,
        // where a thin strand is meant to merge. It is not a bound. It applies to a child only
        // where it melts in a crowd: at least two of the node's other children come within k of
        // it (bounding boxes, so an overestimate of who is near). A thin child that meets one
        // other piece — a sheet on the body in goo's crisp union — is a two-way joint and keeps
        // the plain threshold, as it had while only goo's melt union was damped.
        const crowd = n.damped === true && n.children.length >= 3;
        for (const c of n.children) {
          const damped = crowd && n.children.filter((o) => o !== c && boxGap(nodes[o].box, nodes[c].box) <= n.k).length >= 2;
          if (!(nodes[c].thin < (damped ? n.k / 4 : n.k))) continue;
          out.push(warn("implicit-blend-eats-child",
            damped
              ? `k.implicit: ${n.path} blends (damped) with k = ${mm(n.k)}, more than four times the thickness of ${nodes[c].path} (${mm(nodes[c].thin)} thick) — the blend swallows it`
              : `k.implicit: ${n.path} blends with k = ${mm(n.k)}, wider than ${nodes[c].path} (${mm(nodes[c].thin)} thick) — the blend swallows it into a blob`,
            damped
              ? "Make the blend narrower than four times the thinnest child it joins, or blend that child separately with its own smaller k. See ERROR-PATTERNS.md#implicit-blend-eats-child."
              : "Make the blend narrower than the thinnest child it joins, or blend that child separately with its own smaller k. See ERROR-PATTERNS.md#implicit-blend-eats-child.",
            "parts"));
        }
      }
      if (compiled.ownerRoot >= 0) {
        const thinOf = new Map(nodes[compiled.ownerRoot].children.map((c) => [nodes[c].label, nodes[c].thin]));
        for (const [i, e] of (spec.root.attach ?? []).entries()) {
          const piece = [e.a, e.b].find((l) => thinOf.get(l) < e.k);
          if (piece != null) out.push(warn("implicit-blend-eats-child",
            `k.implicit: root.attach[${i}] blends ${e.a} into ${e.b} with k = ${mm(e.k)}, wider than "${piece}" (${mm(thinOf.get(piece))} thick)`,
            "Use an attach k narrower than both pieces it joins. See ERROR-PATTERNS.md#implicit-blend-eats-child.",
            "parts"));
        }
      }
      return out;
    }),
  },
  {
    id: "implicit-csg-in-disguise",
    run: (ctx) => compiledCalls(ctx).filter(({ spec }) => plainCsg(spec)).map(({ spec }) => (
      [...specNodes(spec.root)].some((n) => n.kind === "solid")
        ? note("implicit-csg-in-disguise",
          "k.implicit builds only solid leaves, boxes, cylinders and halfspaces with sharp booleans. It remeshes solids you already have, and the result is approximate.",
          "Join the solids with the standard ops (union, cut, k.box, k.cylinder). They are exact and faster. Keep a solid leaf for what k.implicit adds: a blend (k > 0), an offset, an onion, a displace or detail.",
          "parts")
        : note("implicit-csg-in-disguise",
          "k.implicit builds only boxes, cylinders and halfspaces with sharp booleans — plain CAD, meshed approximately",
          "Build it with the standard ops (k.box, k.cylinder, union/cut): they are exact, faster, and export a true STEP. Keep k.implicit for blended, organic forms.",
          "parts"))),
  },
  {
    id: "implicit-lipschitz-low",
    run: (ctx) => {
      const out = [];
      let budget = MAX_EXPRS;
      for (const { spec } of compiledCalls(ctx)) {
        for (const [n, path] of specPaths(spec.root)) {
          // A formula that reads a texture would be sampled against lint's stub pixels.
          if (n.kind !== "expr" || n.textures || budget === 0) continue;
          budget--;
          const slope = sampledSlope(compileExprSource(n.sdf, { uniforms: n.uniforms ?? {} }), n.box);
          const declared = n.lipschitz ?? 1;
          if (slope <= SLACK * declared) continue;
          out.push(warn("implicit-lipschitz-low",
            `k.implicit: ${path} changes by up to ${slope.toFixed(1)} per mm on a sample of its box, but declares lipschitz ${declared} — the mesher can step past its surface and open holes`,
            `Set \`lipschitz: ${Math.ceil(slope * 10) / 10}\` (or more) on the node, or rescale the formula toward a true distance. This is a spot check on ${LATTICE ** 3} points, not a bound. See ERROR-PATTERNS.md#implicit-lipschitz-low.`,
            "parts"));
        }
      }
      return out;
    },
  },
];
