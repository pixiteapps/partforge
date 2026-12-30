// OCCT backend via replicad. Same GeometryKernel shape as the Manifold backend,
// and the only backend with toSTEP(). This is where today's drum.js kernel calls
// (makeCylinder, makeHelix+genericSweep, draw/extrude, cut/fuse) now live.
//
// Caching: the SAME createSolidCache as the Manifold backend, bracketed per
// sub-part by jobs.js. Two backend-specific twists:
//   - replicad ops CONSUME their operands (transform/boolean inputs are deleted),
//     so every op that feeds a possibly-cached shape into replicad clones it
//     first. Disposal is free: replicad wrappers release their WASM through a
//     FinalizationRegistry when the JS object is collected, so evicted cache
//     entries need no dispose bookkeeping (unlike Manifold's tracked/cleanup).
//   - translate/rotate are POSE-LAZY: they accumulate rigid steps on the wrap
//     (pose.js) instead of running OCCT transforms, and toMesh caches the BASE
//     solid's tessellation and re-poses the cached vertices in JS. A pose-only
//     param change (a lid's open angle) therefore re-runs no OCCT op at all.
//     Ops that need the real B-rep (booleans, fillet/chamfer/shell, exports,
//     volume, boundingBox) materialize the pending pose through replicad first.
import { edgeMergedBoolean, hasFreeformFace } from "./occt-boolean.js";
import { assertNoCoincidentBoolean } from "./occt-coincidence.js";
import { checkBooleanResult } from "./boolean-gate.js";
import { toEdgeFinder } from "./edge-selector.js";
import { toFaceFinder } from "./face-selector.js";
import { addSugar } from "./solid-sugar.js";
import { makeShape2dFactory } from "./shape2d.js";
import { groupInteractingRegions } from "./region-interaction.js";
import { finishKernel } from "./kernel-front.js";
import { makeProfileWarner } from "./profile-warnings.js";
import { createOcctRepair } from "./occt-repair.js";
import { occtOffset, occtRoundAll } from "./occt-roundall.js";
import { classifyFaceGroups } from "./feature-attribution.js";
import { emscriptenThrowEvidence, labelImportFailure } from "../kernel-error.js";
import { resolveLoftRings, loftRingsKey } from "./loft-rings.js";
import { resolveSweepStations } from "./sweep.js";
import { normalizeProfile } from "./profile.js";
import { roundedRectContour } from "./rounded-solids.js";
import { offsetRegions } from "./contour-offset.js";
import { h } from "./solid-hash.js";
import { createSolidCache } from "./solid-cache.js";
import { composePose, transformPositions, rotateNormals } from "./pose.js";
import { filterBrepEdges } from "./brep-edges.js";
import { meshToStl } from "./mesh-stl.js";
import { heightfieldMesh, hashGridData } from "./heightfield.js";
import { createDataStore } from "./data-store.js";
import { writeStep } from "./occt-step.js";
import { implicitFrames } from "./implicit/frame-report.js";
import { createCage, isCage } from "./subdiv/index.js";
import { readStrokes } from "./subdiv/stroke-read.js";
import { subdivSolid, solidProblem } from "./occt-subdiv.js";
import { loftSolid } from "./occt-loft.js";
import { labelIsSmooth } from "./shading-policy.js";
// One literal on one line: test/organic-docs.test.js holds the guide's copy to it.
const IMPLICIT_ON_OCCT = "implicit: OCCT cannot build k.implicit (it is mesh-native) — this part reached OCCT because meta.backend pins it there, because a fillet or chamfer in the part needs OCCT (a function selector, or an edge the mesh backend cannot blend — the CLI, STL and 3MF build the whole part on one backend), or because the geometry-free probe did not see the k.implicit call (one made only after reading a geometry query); set `meta.backend: \"manifold\"`, give that fillet or chamfer an object selector or a shape the mesh backend can blend, and make the k.implicit call unconditional";
// k.subdiv is mesh-native for the same reasons, and reaches OCCT the same ways: the same
// sentence, naming k.subdiv.
const SUBDIV_ON_OCCT = IMPLICIT_ON_OCCT.replace(/^implicit:/, "subdiv:").replaceAll("k.implicit", "k.subdiv");
// And k.mesh, which is a triangle mesh by definition.
const MESH_ON_OCCT = IMPLICIT_ON_OCCT.replace(/^implicit:/, "mesh:").replaceAll("k.implicit", "k.mesh");
const MESH = { preview: { tolerance: 0.1, angularTolerance: 0.25 }, print: { tolerance: 0.01, angularTolerance: 0.1 } };

// Heightfield sew-time warning threshold, in triangles. Measured by the plan's
// Task 1 probe against this exact sequence: 24,182 triangles sewed in 8.2-8.6s
// (the largest size that stayed under ~10s), 29,750 took 10.4-10.6s. 24000 is a
// round number just under the last confirmed-under-10s measurement, leaving
// headroom for slower hardware than the probe ran on.
const STEP_TRIANGLE_WARN = 24000;
// STEP bytes per input triangle, from the same probe: 2.3-2.6 KB/triangle across
// 7,670 -> 81,590 triangles (~37 STEP entities per triangle), linear in triangle
// count. Only used to put an order-of-magnitude figure in the warning below.
const STEP_KB_PER_TRIANGLE = 2.4;
// Monotonic scratch-filename counter for the emscripten FS round trip in
// stlBufferToShape. A counter, not Date.now()/Math.random(): `build` must be a
// pure function of (k, p, d), and the name never reaches geometry or a cache key.
// Collision-free within a process, which is all that matters — the file is
// written and unlinked inside one synchronous call.
let stlSeq = 0;

// Binary STL ArrayBuffer -> replicad Solid, SYNCHRONOUSLY. This is replicad's own
// `importSTL` body with the `await blob.arrayBuffer()` removed (we already hold an
// ArrayBuffer from meshToStl) — verified against replicad 0.23.1 by the plan's
// Task 1 probe at every grid size up to 81,590 triangles, plus the sewing step OCCT 8
// needs (below). Synchronous matters:
// `build(k, p, d)` is a synchronous pure function, so a part author cannot await,
// and the Manifold backend's `heightfield` is synchronous too.
//
// `getOC`, `localGC` and `cast` are all public replicad exports. Every
// intermediate native object is registered with localGC's `r()` and freed by
// `gc()` in a `finally` — unconditional, unlike the real importSTL, which frees
// only on its two known exit paths and would leak if e.g. `Build()` threw.
// `cast()` hands back a fresh JS handle onto the same reference-counted OCCT
// TShape, so freeing `asSolid` does not invalidate the returned shape.
function stlBufferToShape(replicad, arrayBuffer) {
  const oc = replicad.getOC();
  const [r, gc] = replicad.localGC();
  const fileName = `hf-${stlSeq++}.stl`;
  try {
    oc.FS.writeFile(`/${fileName}`, new Uint8Array(arrayBuffer));
    const reader = r(new oc.StlAPI_Reader());
    const readShape = r(new oc.TopoDS_Shell());
    if (!reader.Read(readShape, fileName)) throw new Error("StlAPI_Reader rejected the mesh");
    // OCCT 8's StlAPI_Reader returns a COMPOUND of unconnected triangle faces where
    // 7.6 returned one shell with shared edges, so the free-edge gate below saw every
    // edge as free. Sewing at a tolerance far below the float32 grid the STL carries
    // restores the shared edges (an open mesh still sews to a shell with free edges,
    // which the gate refuses as before); the shell is then pulled out of the compound.
    const sewing = r(new oc.BRepBuilderAPI_Sewing(1e-6, true, true, true, false));
    sewing.Add(readShape);
    sewing.Perform(r(new oc.Message_ProgressRange()));
    const sewn = r(sewing.SewedShape());
    const shapeUpgrader = r(new oc.ShapeUpgrade_UnifySameDomain(sewn, true, true, false));
    shapeUpgrader.Build();
    const upgradedShape = r(shapeUpgrader.Shape());
    // Watertightness gate. MakeSolid will happily build a "solid" from an OPEN
    // shell and report nothing wrong, which is the silent-corruption mode this
    // guards. Two tempting alternatives were probed on the installed OCCT build
    // and BOTH are inadequate — do not swap this for either:
    //   - `BRepBuilderAPI_MakeSolid.IsDone()` returns true on a freshly
    //     constructed maker before any Add(), and true for a holed shell. It
    //     reports "a maker exists", not "the shell closed".
    //   - A positive-volume check passes too: a 20,790-triangle shell with 40
    //     triangles removed still measured positive volume, only ~3% low.
    // `BRep_Tool.IsClosed_1` is a topological free-edge pass with no geometry —
    // measured at 0 ms (below timer resolution) against a 6.9 s sew. It must be
    // applied to the UPGRADED SHELL, BEFORE MakeSolid: on the resulting solid it
    // falls through to a never-set Closed() flag and answers false even when the
    // shape is watertight. Throwing here lands in heightfield's catch, so the
    // author gets the triangle-count-and-`pitch` message, not a raw OCCT error.
    if (!oc.BRep_Tool.IsClosed(upgradedShape)) throw new Error("the sewn shell is not watertight (it has free edges)");
    const solidSTL = r(new oc.BRepBuilderAPI_MakeSolid());
    // Shell_1 returns a distinct embind handle with its own .delete(), so it is
    // registered like every other intermediate. Safe: Add() copies the shell into
    // the builder before gc() runs.
    const shells = r(new oc.TopExp_Explorer(upgradedShape, oc.TopAbs_ShapeEnum.TopAbs_SHELL, oc.TopAbs_ShapeEnum.TopAbs_SHAPE));
    if (!shells.More()) throw new Error("the sewn mesh has no shell");
    const shell = r(oc.TopoDS.Shell(shells.Current()));
    shells.Next();
    if (shells.More()) throw new Error("the mesh sews into more than one shell");
    solidSTL.Add(shell);
    const asSolid = r(solidSTL.Solid());
    return replicad.cast(asSolid);
  } finally {
    try { oc.FS.unlink(`/${fileName}`); } catch { /* writeFile may never have run */ }
    gc();
  }
}

export function createOcctKernel(replicad) {
  const { makeCylinder, makeBox, makeCircle, makeHelix, assembleWire, genericSweep,
          loft, draw, importSTEP, measureVolume, makeSphere, makeLine, Plane } = replicad;

  // Feature-skip warnings: everything occt-repair (and roundAll) skips or rescues
  // is recorded here as well as console.warned, and jobs.js drains it per
  // sub-part (takeBuildWarnings) onto the meshes message — same channel as the
  // Manifold backend's fillet/chamfer degradation.
  const buildWarnings = [];
  const recordWarning = (msg) => { buildWarnings.push(msg); console.warn(`partforge: ${msg}`); };
  // Profile-validity warnings (profile-warnings.js): one warner per kernel so a
  // self-crossing profile built six times records ONE line; reset per drain.
  const profileWarner = makeProfileWarner(recordWarning);
  // The raw OCCT instance, for the coincident-boolean guard (occt-coincidence.js).
  // Absent (older replicad, or a boot path that skipped setOC) the guard is a no-op —
  // detection is an upgrade, never a dependency.
  let occtInstance = null;
  try { occtInstance = replicad.getOC(); } catch { /* guard disabled */ }
  const guardBoolean = (opName, solids) => assertNoCoincidentBoolean(occtInstance, opName, solids);
  // Fillet/chamfer/shell failure recovery (skip-on-failure, chamfer binary search) —
  // see occt-repair.js for the policies and why they differ per op.
  const { validChamfer, safeOp } = createOcctRepair(measureVolume, recordWarning);

  // Boolean result gate (boolean-gate.js): the coincidence guard above refuses the
  // one degenerate CONSTRUCTION it can recognise before a boolean runs; this judges
  // the RESULT afterwards, by volume, and throws on the impossible — a union
  // smaller than an input, a cut that grew, a negative volume, and the documented
  // silent failure where OCCT hands back one operand instead of the union.
  // `judge(op, shapes, run)` owns the ordering: operand volumes are read BEFORE
  // `run` (replicad consumes what it fuses/cuts, so a fused tool measured
  // afterwards would be a deleted shape), the result's after; both are memoized
  // per replicad shape, since a judged result is the next op's operand. A
  // one-operand call runs unjudged and unmeasured (the gate has nothing to
  // compare). The probes run only on the signatures the inequalities cannot
  // decide: an enclosure test off bounding boxes first — a padded B-spline box
  // can only make enclosure HARDER to prove, the safe direction — then one
  // intersect on clones, freed at once. That intersect goes through the
  // coincidence guard like every other boolean here, because it runs on exactly
  // the operand pair that just misbehaved: a refused pair answers "nothing
  // inside", which on the equal-volume signature is the refusal the gate was
  // about to make anyway rather than a grind the WASM build cannot abort. A
  // refusal is remembered by cache key so a live edit does not re-pay the failing
  // boolean and its probe on every rebuild, and the refused shape is freed.
  const volumes = new WeakMap();
  const volumeOf = (s) => {
    let v = volumes.get(s);
    if (v === undefined) { v = measureVolume(s); volumes.set(s, v); }
    return v;
  };
  // Every boolean goes through here. Operands with a freeform face (a thread, a
  // sweep, a loft) skip replicad's face merge, which can grind without end where
  // such a face meets a cylinder it crosses (occt-boolean.js). Neither operand is
  // consumed.
  const freeform = new WeakMap();
  const isFreeform = (s) => {
    let v = freeform.get(s);
    if (v === undefined) { v = hasFreeformFace(replicad.getOC(), s.wrapped); freeform.set(s, v); }
    return v;
  };
  const REPLICAD_OP = { cut: "cut", fuse: "fuse", intersect: "intersect" };
  const boolean = (kind, a, b) => (isFreeform(a) || isFreeform(b)
    ? edgeMergedBoolean(replicad, kind, a, b)
    : a.clone()[REPLICAD_OP[kind]](b.clone()));
  const BOX_SLACK = 1e-3; // mm — an enclosure test, not a measurement
  const encloses = (a, b) => {
    const [amin, amax] = a.boundingBox.bounds, [bmin, bmax] = b.boundingBox.bounds;
    return [0, 1, 2].every((k) => bmin[k] >= amin[k] - BOX_SLACK && bmax[k] <= amax[k] + BOX_SLACK);
  };
  const judge = (op, shapes, run, label = op) => {
    if (shapes.length < 2) return run();
    const operandVolumes = shapes.map(volumeOf);
    const result = run();
    const err = checkBooleanResult(op, operandVolumes, volumeOf(result), {
      encloses: (i, j) => encloses(shapes[i], shapes[j]),
      overlap: (i, j) => {
        try { guardBoolean("intersect", [shapes[i], shapes[j]]); }
        catch (e) { if (e?.code === "COINCIDENT_BOOLEAN") return 0; throw e; }
        let x;
        try { x = boolean("intersect", shapes[i], shapes[j]); return measureVolume(x); }
        finally { x?.delete?.(); }
      },
    }, label);
    if (err) { result.delete?.(); throw err; }
    return result;
  };
  const refusals = new Map();
  const judgedCache = (key, make) => {
    const remembered = refusals.get(key);
    if (remembered) throw remembered;
    return cached(key, () => {
      try { return make(); } catch (e) {
        if (e?.code === "BOOLEAN_RESULT_INVALID") refusals.set(key, e);
        throw e;
      }
    });
  };

  // name -> { shape, digest } | { error, digest } — imported geometry the framework
  // registers pre-build via `_registerImport` (kernel-lifetime, untracked by the
  // solid cache: imports are the framework's own memo, keyed by name+digest).
  const imports = new Map();
  const throwEvidence = (value) => emscriptenThrowEvidence(replicad.getOC?.(), value);
  // name -> { digest, width, height, data } — depth-map grids the framework
  // registers pre-build via `_registerImage` (ensureImages). Kernel-lifetime like
  // `imports` above, and plain data rather than OCCT objects, so there is nothing
  // to free.
  const images = new Map();
  // Numeric data files the framework registers pre-build via `_registerData`
  // (ensureData). Kernel-lifetime plain data, like `images`.
  const dataStore = createDataStore();

  const cache = createSolidCache();
  // Boundary ops route through cache.lookup. pin is unused here (no cleanup() —
  // GC frees WASM via replicad's FinalizationRegistry) and dispose is a no-op:
  // dropping the evicted reference is all the freeing OCCT needs.
  const cached = (hash, make) => cache.lookup(hash, () => {
    const value = make();
    return { value, pin: value, dispose: () => {} };
  });
  // Function-form selectors (the raw replicad finder escape hatch) can capture
  // params in a closure the source text doesn't show, so they can't be trusted to
  // a content hash: give each call a fresh key, making the op and everything
  // downstream of it a cache miss. Declarative selectors hash normally.
  let unhashable = 0;
  const selKey = (sel) => (typeof sel === "function" ? `fn#${unhashable++}` : sel);

  // Feature labels: each entry snapshots the labeled solid's geometry at the moment
  // the label applies; materialization moves the snapshots along with the shape,
  // booleans merge the two sides' lists. At toMesh() time result faces are
  // classified against the snapshots — in BASE space for a posed solid, which is
  // sound because classification is pose-invariant (both meshes share the frame).
  const cloneLabels = (ls) => ls.map((l) => ({ label: l.label, snapshot: l.snapshot.clone() }));
  const mapLabels = (ls, f) => ls.map((l) => ({ label: l.label, snapshot: f(l.snapshot.clone()) }));

  // Apply pending pose steps to a (freshly cloned) replicad shape.
  const applySteps = (sh, steps) => steps.reduce(
    (cur, st) => (st.t === "translate" ? cur.translate(st.v) : cur.rotate(st.deg, st.center, st.axis)), sh);

  // `hash` is the content hash of the POSED solid; `baseHash` keys the pose-free
  // base (they're equal when `pose` is empty). Every op below that consumes a
  // shape clones it first — cached values must survive reuse across builds.
  const wrap = (shape, labels = [], hash, pose = [], baseHash = hash) => {
    // Materialize the pending pose through replicad, yielding a pose-free wrap.
    // Cached under the posed hash so repeated ops on the same posed solid reuse it.
    const mat = () => (pose.length === 0 ? self : cached(hash, () => wrap(
      applySteps(shape.clone(), pose),
      labels.map((l) => ({ label: l.label, snapshot: applySteps(l.snapshot.clone(), pose) })),
      hash,
    )));

    // The base solid's tessellation (+ label classification), cached per quality.
    // Pose-independent by construction: meshed from the base shape and base-space
    // snapshots, so every pose of the same base reuses one entry.
    const baseMesh = (quality) => cached(h("mesh", baseHash, quality), () => {
      const m = shape.mesh(MESH[quality]);
      const out = {
        positions: Float32Array.from(m.vertices),
        normals: Float32Array.from(m.normals),   // analytic per-face-vertex normals — smooth by construction
        edges: filterBrepEdges(m, shape.meshEdges(MESH[quality])), // true B-rep edges, tangent-filtered
        indices: Uint32Array.from(m.triangles),
        triangles: m.triangles.length / 3,
      };
      if (labels.length) {
        const soups = labels.map((l) => {
          const lm = l.snapshot.clone().mesh(MESH.preview); // clone: mesh() must not disturb the kept snapshot
          return { label: l.label, vertices: lm.vertices, triangles: lm.triangles };
        });
        Object.assign(out, classifyFaceGroups(m, soups));
      }
      return out;
    });
    // Fresh posed copies of the cached arrays — jobs.js transfers the buffers to
    // the main thread (detaching them), so the cache must never hand out its own.
    const posedPositions = (base) => {
      const positions = Float32Array.from(base.positions);
      if (pose.length) transformPositions(positions, composePose(pose));
      return positions;
    };
    const posedNormals = (base) => {
      const normals = Float32Array.from(base.normals);
      if (pose.length) rotateNormals(normals, composePose(pose)); // rotation only — normals are directions
      return normals;
    };
    const posedEdges = (base) => {
      const edges = Float32Array.from(base.edges);
      if (pose.length) transformPositions(edges, composePose(pose)); // segment endpoints pose like positions
      return edges;
    };

    const self = addSugar({
      _s: shape,
      _labels: labels,
      _hash: hash,
      _baseHash: baseHash,
      _pose: pose,
      _mat: () => mat(),
      label: (name, opts) => {
        labelIsSmooth(opts); // validated only: B-rep faces keep their own shading
        const a = mat();
        return wrap(a._s, [...cloneLabels(a._labels), { label: name, snapshot: a._s.clone() }], h("label", hash, name));
      },
      cut: (t) => {
        const key = h("cut", hash, t._hash);
        return judgedCache(key, () => {
          const a = mat(), b = t._mat();
          guardBoolean("cut", [a._s, b._s]);
          const result = judge("cut", [a._s, b._s], () => boolean("cut", a._s, b._s));
          return wrap(result, [...cloneLabels(a._labels), ...cloneLabels(b._labels)], key);
        });
      },
      cutAll: (tools) => {
        const key = h("cutAll", hash, tools.map((t) => t._hash));
        return judgedCache(key, () => {
          const a = mat(), bs = tools.map((t) => t._mat());
          if (bs.length === 0) return wrap(a._s.clone(), cloneLabels(a._labels), key);
          const toolShapes = bs.map((b) => b._s);
          // All pairs, tools included: the cut below first fuses the tools
          // together, so tool-to-tool contact hangs exactly like target-to-tool
          // (the measured case WAS two tools — a bore and its thread).
          guardBoolean("cutAll", [a._s, ...toolShapes]);
          // The tool fuse is a union in its own right — the bore + thread case
          // fails HERE (the thread dropped, the cut then honestly removes a plain
          // bore), so it is judged as one before the cut is.
          const fusedTools = judge("union", toolShapes,
            () => bs.slice(1).reduce((acc, b) => boolean("fuse", acc, b._s), bs[0]._s.clone()),
            "cutAll (tools)");
          const result = judge("cutAll", [a._s, ...toolShapes], () => boolean("cut", a._s, fusedTools));
          return wrap(
            result,
            [...cloneLabels(a._labels), ...bs.flatMap((b) => cloneLabels(b._labels))],
            key,
          );
        });
      },
      intersect: (t) => {
        const key = h("intersect", hash, t._hash);
        return judgedCache(key, () => {
          const a = mat(), b = t._mat();
          guardBoolean("intersect", [a._s, b._s]);
          const result = judge("intersect", [a._s, b._s], () => boolean("intersect", a._s, b._s));
          return wrap(result, [...cloneLabels(a._labels), ...cloneLabels(b._labels)], key);
        });
      },
      union: (t) => {
        const key = h("union", [hash, t._hash]);
        return judgedCache(key, () => {
          const a = mat(), b = t._mat();
          guardBoolean("union", [a._s, b._s]);
          const result = judge("union", [a._s, b._s], () => boolean("fuse", a._s, b._s));
          return wrap(result, [...cloneLabels(a._labels), ...cloneLabels(b._labels)], key);
        });
      },
      clone: () => wrap(shape.clone(), cloneLabels(labels), hash, pose, baseHash),
      boundingBox: () => {
        const [min, max] = mat()._s.boundingBox.bounds; // addSugar derives center/size
        return { min: [...min], max: [...max] };
      },
      // Pose-lazy: no OCCT work, just a recorded step + the composed hash.
      translate: (v) => wrap(shape, labels, h("translate", hash, v), [...pose, { t: "translate", v }], baseHash),
      rotate: (deg, center, axis) => wrap(shape, labels, h("rotate", hash, deg, center, axis), [...pose, { t: "rotate", deg, center, axis }], baseHash),
      mirror: (plane) => {
        const key = h("mirror", hash, plane);
        return cached(key, () => {
          const a = mat();
          return wrap(a._s.clone().mirror(plane), mapLabels(a._labels, (s) => s.mirror(plane)), key);
        });
      },
      scale: (factor, center) => { // factor validated (and center defaulted) by addSugar
        const key = h("scale", hash, factor, center);
        return cached(key, () => {
          const a = mat();
          return wrap(a._s.clone().scale(factor, center), mapLabels(a._labels, (s) => s.scale(factor, center)), key);
        });
      },
      toMesh: ({ quality = "preview" } = {}) => {
        const base = baseMesh(quality);
        const out = {
          positions: posedPositions(base),
          normals: posedNormals(base), // analytic — the viewer must NOT re-crease these
          edges: posedEdges(base),     // empty array = "no feature edges", not "unknown"
          indices: Uint32Array.from(base.indices),
          triangles: base.triangles,
        };
        if (base.featureIds) { out.featureIds = Uint16Array.from(base.featureIds); out.features = base.features; }
        return out;
      },
      toSTL: ({ quality = "print" } = {}) => {
        const base = baseMesh(quality);
        return Promise.resolve(meshToStl(posedPositions(base), Uint32Array.from(base.indices)));
      },
      fillet: (radius, selector) => {
        const key = h("fillet", hash, radius, selKey(selector));
        return cached(key, () => {
          const a = mat();
          // radius 0 is the identity per the contract — skip the kernel call so it
          // can't trip the repair path's "feature skipped" warning.
          if (radius === 0) return wrap(a._s.clone(), cloneLabels(a._labels), key);
          return wrap(safeOp(a._s.clone(), (sh) => sh.fillet(radius, toEdgeFinder(selector)), `fillet(${radius})`), cloneLabels(a._labels), key);
        });
      },
      chamfer: (distance, selector) => {
        const key = h("chamfer", hash, distance, selKey(selector));
        // validChamfer probes on internal clones and never consumes its input.
        return cached(key, () => {
          const a = mat();
          if (distance === 0) return wrap(a._s.clone(), cloneLabels(a._labels), key); // identity, same as fillet(0)
          return wrap(validChamfer(a._s, toEdgeFinder(selector), distance), cloneLabels(a._labels), key);
        });
      },
      roundAll: (r) => {
        const key = h("roundAll", hash, r);
        return cached(key, () => {
          const a = mat();
          if (r === 0) return wrap(a._s.clone(), cloneLabels(a._labels), key);
          return wrap(occtRoundAll(replicad, a._s, r, recordWarning), cloneLabels(a._labels), key);
        });
      },
      // Never skips: a failed offset throws `offset-failed` (occt-roundall.js says why).
      offset: (d) => {
        if (!Number.isFinite(d)) throw new Error(`offset: d must be a finite number (got ${d})`);
        const key = h("offset", hash, d);
        return cached(key, () => {
          const a = mat();
          if (d === 0) return wrap(a._s.clone(), cloneLabels(a._labels), key);
          return wrap(occtOffset(replicad, a._s, d), cloneLabels(a._labels), key);
        });
      },
      shell: (thickness, openFaces) => {
        if (openFaces == null) throw new Error("shell: openFaces is required (a fully closed hollow is not supported)");
        const key = h("shell", hash, thickness, selKey(openFaces));
        // replicad shells inward with a positive thickness in this version, keeping outer dimensions.
        return cached(key, () => {
          const a = mat();
          return wrap(safeOp(a._s.clone(), (sh) => sh.shell(thickness, toFaceFinder(openFaces)), `shell(${thickness})`), cloneLabels(a._labels), key);
        });
      },
      volume: () => volumeOf(mat()._s), // shares the gate's memo — a judged result is already measured
      // Same default as toSTL: an export is an export, so a .3mf must not ship a
      // coarser tessellation than the .stl of the same solid would.
      toIndexedMesh: ({ quality = "print" } = {}) => {
        const base = baseMesh(quality);
        return { positions: posedPositions(base), indices: Uint32Array.from(base.indices) };
      },
    });
    return self;
  };

  // cylinder OR frustum (loft of two circles) when rb !== rt
  const cylinder = (rb, rt, hgt, { center = false } = {}) => {
    const key = h("cylinder", rb, rt, hgt, center);
    return cached(key, () => {
      const z0 = center ? -hgt / 2 : 0;
      if (Math.abs(rb - rt) < 1e-9) return wrap(makeCylinder(rb, hgt, [0, 0, z0]), [], key);
      const w1 = assembleWire([makeCircle(rb, [0, 0, z0])]);
      const w2 = assembleWire([makeCircle(rt, [0, 0, z0 + hgt])]);
      return wrap(loft([w1, w2]), [], key);
    });
  };

  // Rounded box. side > 0: an arc-exact rounded-rect extrusion (real CIRCLE
  // wall edges in STEP) with each rim rounded by ONE native fillet on its
  // smooth rim loop — exact torus/sphere corner patches, matching the mesh
  // backend's ring semantics by construction. side = 0: rim round-overs are
  // CUT with strip-minus-quarter-cylinder wedges running the full edge
  // length, so corners are the deterministic intersection of adjacent
  // round-overs (native fillet's vertex blend is kernel-specific and the
  // mesh backend could not reproduce it — see the design spec).
  const roundedBox = ({ size, center, round }) => {
    const [w, d, hgt] = size;
    const { side, top, bottom } = round;
    const key = h("roundedBox", size, center, side, top, bottom);
    return cached(key, () => {
      const z0 = center ? -hgt / 2 : 0;
      if (side > 0) {
        let s = contourDrawing(roundedRectContour(w, d, side)).sketchOnPlane("XY", z0).extrude(hgt);
        // A rim fillet can only remove material, never add it — OCCT's fillet is
        // known to produce invalid-but-nonempty geometry at certain degenerate
        // boundaries (e.g. rim radius == side on a stadium profile), so gate
        // acceptance on strict volume reduction rather than just "non-empty".
        const isRimFilletValid = (vol, before) => vol > 0 && vol < before - 1e-9;
        if (top > 0) s = safeOp(s, (sh) => sh.fillet(top, (e) => e.inPlane("XY", z0 + hgt)), `fillet(${top})`, isRimFilletValid);
        if (bottom > 0) s = safeOp(s, (sh) => sh.fillet(bottom, (e) => e.inPlane("XY", z0)), `fillet(${bottom})`, isRimFilletValid);
        return wrap(s, [], key);
      }
      let s = makeBox([-w / 2, -d / 2, z0], [w / 2, d / 2, z0 + hgt]);
      for (const [rim, zFace, into] of [[top, z0 + hgt, -1], [bottom, z0, 1]]) {
        if (!(rim > 0)) continue;
        const zAxis = zFace + into * rim;
        const zMin = Math.min(zFace, zAxis), zMax = Math.max(zFace, zAxis);
        for (const sy of [1, -1]) { // ±Y walls: strip + quarter-cylinder axis along X
          const strip = makeBox([-w / 2, sy > 0 ? d / 2 - rim : -d / 2, zMin],
            [w / 2, sy > 0 ? d / 2 : -d / 2 + rim, zMax]);
          const cyl = makeCylinder(rim, w + 4, [-w / 2 - 2, sy * (d / 2 - rim), zAxis], [1, 0, 0]);
          s = s.cut(strip.cut(cyl));
        }
        for (const sx of [1, -1]) { // ±X walls: strip + axis along Y
          const strip = makeBox([sx > 0 ? w / 2 - rim : -w / 2, -d / 2, zMin],
            [sx > 0 ? w / 2 : -w / 2 + rim, d / 2, zMax]);
          const cyl = makeCylinder(rim, d + 4, [sx * (w / 2 - rim), -d / 2 - 2, zAxis], [0, 1, 0]);
          s = s.cut(strip.cut(cyl));
        }
      }
      return wrap(s, [], key);
    });
  };

  // Draw a closed Drawing from a Contour: a legacy 2-D point list (all straight edges,
  // the former polyDrawing) OR an ArcContour whose { to, via } segments become true
  // OCCT arc edges via threePointsArcTo — so a rounded corner survives to STEP as a
  // real CIRCLE B-rep entity, not a fan of LINEs. Cubic segments ({ to, c1, c2 })
  // map to cubicBezierCurveTo for exact B-rep spline edges. close() joins the last
  // point back to the start with a straight edge (mirrors the implied ArcContour closure).
  // A point list may repeat a point (an outline whose chamfer is 0 lists its corner
  // twice). Manifold ignores the zero-length edge; OCCT throws StdFail_NotDone building
  // it, so a part previews and then fails STEP export. Skip the repeats — the outline
  // is the same shape without them. A curve contour gets the same skip for a line
  // segment that ends where it starts: font outlines carry them (the bundled Roboto's
  // "s" has eleven), so cut lettering used to fail the same way.
  const samePoint = (a, b) => a[0] === b[0] && a[1] === b[1];
  const contourDrawing = (contour) => {
    if (Array.isArray(contour)) {
      let pen = draw(contour[0]), at = contour[0];
      for (let i = 1; i < contour.length; i++) {
        if (samePoint(contour[i], at)) continue;
        pen = pen.lineTo(contour[i]);
        at = contour[i];
      }
      return pen.close();
    }
    let pen = draw(contour.start), at = contour.start;
    for (const seg of contour.segments) {
      if (!seg.c1 && !seg.via && samePoint(seg.to, at)) continue;
      pen = seg.c1 ? pen.cubicBezierCurveTo(seg.to, seg.c1, seg.c2)
          : seg.via ? pen.threePointsArcTo(seg.to, seg.via)
          : pen.lineTo(seg.to);
      at = seg.to;
    }
    return pen.close();
  };

  // Shape2D's tessellation LOD: the segment count toRegions()/simple() discretize
  // curve contours at. 64 preserves the LOD the Drawing-backed Shape2D materialized
  // at, so toRegions() output keeps the resolution parts already depend on.
  const SHAPE2D_SEGS = 64;
  // Region (outer + holes) -> Drawing, exactly like extrude's former inline region
  // path: draw the outer contour, then .cut() each hole Drawing out of it.
  const drawingFromProfile = (profile) => {
    const { outer, holes } = normalizeProfile(profile);
    let region = contourDrawing(outer);
    for (const hole of holes) region = region.cut(contourDrawing(hole));
    return region;
  };
  // Region list -> Drawing, for extrude/revolve (via drawingFor below).
  //
  // A Shape2D's regions are NOT guaranteed disjoint: booleans/offset emit disjoint
  // regions (an island inside a hole is its own top-level region), but k.shape2d([...])
  // lifts a hand-authored region array verbatim, so two of them may overlap. The old
  // left-fold `acc.fuse(region)` unioned them correctly but re-organised every
  // accumulated blueprint on each fuse (replicad organiseBlueprints → containment
  // search), so N regions cost O(N²) — a ~1,500-triangle lattice took ~45 s and
  // gigabytes of embind wrappers. Now regions are grouped by whether they actually
  // INTERACT (see regionsInteract); a region that touches no other is turned straight
  // into Blueprints with no boolean at all, and only genuinely interacting clusters
  // are fused, as a balanced tree.
  //
  // A region becomes an outer Blueprint plus its hole Blueprints in one CompoundBlueprint
  // (outer first — what organiseBlueprints would produce); holes are never cut one at a
  // time, since each cut2D re-organises too. Hole winding is irrelevant: replicad's
  // CompoundSketch.face() runs ShapeFix_Face.FixOrientation.
  const { Drawing, Blueprints, CompoundBlueprint } = replicad;
  const bpOf = (contour) => contourDrawing(contour).innerShape;
  const regionBlueprint = (rg) => (rg.holes.length
    ? new CompoundBlueprint([bpOf(rg.outer), ...rg.holes.map(bpOf)])
    : bpOf(rg.outer));
  const fuseBalanced = (drawings) => {
    while (drawings.length > 1) {
      const next = [];
      for (let i = 0; i < drawings.length; i += 2)
        next.push(i + 1 < drawings.length ? drawings[i].fuse(drawings[i + 1]) : drawings[i]);
      drawings = next;
    }
    return drawings[0];
  };
  const drawingFromRegions = (regions) => {
    if (regions.length === 0) return null;
    const parts = [];
    for (const group of groupInteractingRegions(regions, SHAPE2D_SEGS)) {
      if (group.length === 1) { parts.push(regionBlueprint(group[0])); continue; }
      const fused = fuseBalanced(group.map((rg) => new Drawing(regionBlueprint(rg)))).innerShape;
      parts.push(...(fused instanceof Blueprints ? fused.blueprints : [fused]));
    }
    return new Drawing(parts.length === 1 ? parts[0] : new Blueprints(parts));
  };

  // 2-D boolean value: the SHARED Shape2D (shape2d.js), identical to the Manifold
  // backend's. Storage is the curve-native contour IR and every op — including
  // `offset`, now the shared native engine — runs on it in pure JS; no Drawing
  // exists until a shape is handed to a kernel op. `extrude`/`revolve` are thunks
  // because `kernel` is defined below.
  const shape2d = makeShape2dFactory({
    segs: SHAPE2D_SEGS,
    extrude: (o) => kernel.extrude(o),
    revolve: (o) => kernel.revolve(o),
    recordWarning,
    warnProfile: profileWarner.warn,
  });
  // Lazy Drawing materialization for the kernel ops that need one. drawingFromRegions
  // draws a FRESH Drawing on every call, so callers never need to .clone() the result
  // before handing it to a consuming replicad op.
  // An empty shape (e.g. the intersection of two disjoint shapes) has no regions to
  // draw; say so rather than letting the null reach replicad as a TypeError.
  const drawingFor = (shape) => drawingFromRegions(shape._regions)
    ?? (() => { throw new Error("Shape2D: the shape is empty — nothing to build"); })();

  // extrude a 2-D polygon from z=0 (arguments validated by the kernel front)
  const prism = (pts, hgt, { twist = 0, scaleTop = 1 } = {}) => {
    const key = h("prism", pts, hgt, twist, scaleTop);
    return cached(key, () => {
      const sketch = contourDrawing(pts).sketchOnPlane("XY");
      if (twist === 0 && scaleTop === 1) return wrap(sketch.extrude(hgt), [], key);
      const cfg = {};
      if (twist !== 0) cfg.twistAngle = twist;
      if (scaleTop !== 1) cfg.extrusionProfile = { profile: "linear", endFactor: scaleTop };
      return wrap(sketch.extrude(hgt, cfg), [], key);
    });
  };

  // revolve a lathe profile [[r,z],…] around the Z axis (degrees defaults to 360)
  const revolve = (pts, { degrees = 360 } = {}) => {
    const key = h("revolve", pts && pts._shape2d ? pts._hash : pts, degrees);
    return cached(key, () => {
      const region = pts && pts._shape2d ? drawingFor(pts) : contourDrawing(pts);
      return wrap(region.sketchOnPlane("XZ").revolve([0, 0, 1], { angle: degrees }), [], key);
    });
  };

  // extrude a polygon-with-holes region from z=0: cut each hole Drawing out of the outer
  // Drawing (winding-agnostic 2-D boolean), sketch it, then extrude (twist/taper via cfg).
  // A Shape2D `profile` (curve-native, possibly multi-region) materializes through
  // drawingFor — a fresh Drawing per call, so no .clone() is needed before the
  // sketch consumes it (replicad booleans/extrude consume their operand).
  const extrude = (profile, hgt, { twist = 0, scaleTop = 1 } = {}) => {
    const key = h("extrude", profile && profile._shape2d ? profile._hash : profile, hgt, twist, scaleTop);
    return cached(key, () => {
      const region = profile && profile._shape2d ? drawingFor(profile) : drawingFromProfile(profile);
      const sketch = region.sketchOnPlane("XY");
      if (twist === 0 && scaleTop === 1) return wrap(sketch.extrude(hgt), [], key);
      const cfg = {};
      if (twist !== 0) cfg.twistAngle = twist;
      if (scaleTop !== 1) cfg.extrusionProfile = { profile: "linear", endFactor: scaleTop };
      return wrap(sketch.extrude(hgt, cfg), [], key);
    });
  };

  // ring loft: mode "curve" (structurally identical curve rings) lofts the ORIGINAL
  // baked contours as true arc/spline wires — STEP stays curve-exact; every other mode
  // lofts the same resolved point rings the Manifold backend stitches, so parity is by
  // construction (ThruSections' own wire-matching never gets to pick a different seam).
  // closed:true loops are Manifold-only (replicad loft is open).
  // ThruSections can hand back a NEGATIVELY-oriented solid for some all-cubic wires
  // even though every input wire is CCW (arc and line wires never trigger this), so a
  // volume latch restores the positive orientation — the OCCT twin of loftMesh's
  // whole-mesh volume<0 rebuild on the Manifold side.
  const loftOp = (rings, { ruled = true, closed = false } = {}) => {
    if (closed) throw new Error("loft: closed:true loops are only supported on the Manifold backend");
    const key = h("loft", loftRingsKey(rings), ruled);
    return cached(key, () => {
      const { mode, resolved } = resolveLoftRings(rings);
      const wires = resolved.map(({ pts2d, contour, z }) =>
        (mode === "curve" ? contourDrawing(contour) : contourDrawing(pts2d)).sketchOnPlane("XY", z).wire);
      const solid = loft(wires, { ruled });
      if (measureVolume(solid) < 0) solid.wrapped.Reverse();
      return wrap(solid, [], key);
    });
  };

  // loftSmooth's steered stations as an exact solid (occt-loft.js).
  const loftAligned = (rings) => {
    const key = h("loftAligned", rings);
    return cached(key, () => wrap(new replicad.Solid(loftSolid(replicad.getOC(), rings,
      (contour, z, frame) => {
        const drawn = contourDrawing(contour);
        const sketch = frame ? drawn.sketchOnPlane(new Plane(frame.o, frame.x, frame.n)) : drawn.sketchOnPlane("XY", z);
        try { return sketch.face(); } finally { sketch.delete(); }
      })), [], key));
  };

  // Sweep a 2-D profile along a 3-D polyline path. DEFAULT (§3A recipe): loft the SAME
  // 3-D stations resolveSweepStations() hands the Manifold backend, as ruled polygon wires
  // — so the two backends produce identical elbow geometry by construction (the loft-parity
  // mechanism, not a tolerance). smooth:true switches to the OCCT-native genericSweep along
  // a spline spine for an exact swept B-rep (STEP-exact / preview-faceted, parity waived —
  // the same contract loft ships for ruled:false). closed:true loops are Manifold-only.
  const sweepSmooth = (profile2D, path3D, cornerRadius, key) => {
    const edges = [];
    for (let i = 0; i < path3D.length - 1; i++) edges.push(makeLine(path3D[i], path3D[i + 1]));
    const spine = assembleWire(edges);
    const t0 = [path3D[1][0] - path3D[0][0], path3D[1][1] - path3D[0][1], path3D[1][2] - path3D[0][2]];
    const profileWire = contourDrawing(profile2D).sketchOnPlane(new Plane(path3D[0], null, t0)).wire;
    return wrap(genericSweep(profileWire, spine, {
      transitionMode: cornerRadius > 0 ? "round" : "right", // sharp miter analogue vs rounded joint
      forceProfileSpineOthogonality: true,
    }), [], key);
  };
  const sweep = (profile2D, path3D, { closed = false, cornerRadius = 0, ruled = true, smooth = false } = {}) => {
    if (closed) throw new Error("sweep: closed:true loops are only supported on the Manifold backend");
    const key = h("sweep", profile2D, path3D, closed, cornerRadius, ruled, smooth);
    return cached(key, () => {
      if (smooth) return sweepSmooth(profile2D, path3D, cornerRadius, key);
      const { stations } = resolveSweepStations(profile2D, path3D, { closed, cornerRadius });
      const wires = stations.map((ring) => assembleWire(ring.map((p, i) => makeLine(p, ring[(i + 1) % ring.length]))));
      return wrap(loft(wires, { ruled }), [], key);
    });
  };

  // circle profile swept along a helix (frenet)
  const helixSweptTube = (o) => {
    const key = h("helixSweptTube", o);
    return cached(key, () => {
      const { pathR, profileR, pitch, turns, z0, lefthand } = o;
      const spine = makeHelix(pitch, pitch * turns, pathR, [0, 0, z0], [0, 0, 1], lefthand);
      const dir = lefthand ? -1 : 1;
      const tangent = [0, dir * pathR, pitch / (2 * Math.PI)];
      const profile = assembleWire([makeCircle(profileR, [pathR, 0, z0], tangent)]);
      return wrap(genericSweep(profile, spine, { frenet: true }), [], key);
    });
  };

  // Height-map relief. The grid -> triangle conversion is the SAME pure leaf the
  // Manifold backend uses (heightfield.js), so both kernels build from identical
  // triangle data; the difference is only what happens next. Here the triangles go
  // out through meshToStl and back in through OCCT's own mesh->B-rep path
  // (StlAPI_Reader + ShapeUpgrade_UnifySameDomain + MakeSolid — see
  // stlBufferToShape above). The result booleans, fillets and exports to STEP like
  // any other B-rep shape; its surface is triangulated rather than analytic, which
  // is the accepted trade for STEP support on a depth map.
  const heightfield = (src, opts = {}) => {
    const grid = typeof src === "string" ? images.get(src) : src;
    if (!grid) throw new Error(`heightfield: unknown image "${src}" — declare it in the part's \`images\` field`);
    const build = (key) => {
      const { positions, indices, warnings } = heightfieldMesh(grid, opts);
      // Only runs on a cache MISS for a registered image (and on every call for an
      // inline grid, which always takes the bypass below), so a pitch clamp is not
      // re-warned on a warm rebuild — the same intentional dedup as Manifold's.
      for (const w of warnings) recordWarning(w);
      const tris = indices.length / 3;
      // ONE warning carrying both facts, because sew time and STEP size are both
      // linear in triangle count — a second threshold would buy nothing. The size
      // figure is deliberately hedged: ShapeUpgrade_UnifySameDomain merges only
      // genuinely coplanar faces, so a flat relief compresses far better than a
      // high-frequency one at the same triangle count.
      if (tris > STEP_TRIANGLE_WARN) {
        const mb = (tris * STEP_KB_PER_TRIANGLE) / 1024;
        recordWarning(`heightfield: ${tris} triangles on the B-rep backend — sewing is slow above ${STEP_TRIANGLE_WARN} and STEP export will be roughly ${mb.toFixed(0)} MB (a content-dependent estimate: only coplanar faces merge, so a flat relief exports far smaller than a high-frequency one). Raise \`pitch\` to reduce the triangle count.`);
      }
      // Written OUTSIDE the try below: an allocation failure here is a mesh-size
      // problem, not a sewing failure, and must not be reported as one.
      const stl = meshToStl(positions, indices);
      let shape;
      try {
        shape = stlBufferToShape(replicad, stl);
      } catch (e) {
        throw new Error(
          `heightfield: could not sew ${tris} triangles into a B-rep solid (${e.message}). ` +
          "Raise `pitch` to reduce the triangle count, or build this sub-part on the Manifold backend.",
        );
      }
      return wrap(shape, [], key);
    };
    // Only a REGISTERED image carries a content digest to key the cache on. An
    // inline {width,height,data} grid has no identity of its own, so keying it on
    // a literal would let two DIFFERENT inline grids at the same options collide
    // and hand the second caller the first one's solid. Bypass the cache for those
    // — the inline path is the test/low-level path and isn't performance-sensitive
    // — but still give the solid a real content fingerprint in its `_hash`, since
    // that hash feeds DOWNSTREAM boolean cache keys (cut/union). Matches the
    // Manifold backend exactly.
    if (typeof src !== "string") {
      return build(h("heightfield-inline", grid.width, grid.height, hashGridData(grid.data),
        opts.w, opts.d, opts.base, opts.maxZ, opts.pitch, opts.invert, opts.range, opts.origin));
    }
    const key = h("heightfield", grid.digest, opts.w, opts.d, opts.base, opts.maxZ,
      opts.pitch, opts.invert, opts.range, opts.origin);
    return cached(key, () => build(key));
  };

  // k.implicit is mesh-native: its booleans are mesh booleans, which OCCT cannot
  // run on a triangulated body. A STEP export meshes implicit sub-parts on Manifold
  // and writes them as tessellated solids (export-controller.js, occt-step.js), so a
  // sub-part reaches this throw only when it was routed here: a meta.backend pin, a
  // fillet or chamfer that fell back to OCCT in a job that builds the whole part on one
  // backend (the CLI, STL, 3MF), or a k.implicit call the geometry-free probe could not
  // see. No `.code`: an export wraps an uncoded error with the piece's name
  // (exportPieceError), and the CLI's retry knows this one by its opening words (bin/cli.js).
  const implicit = () => {
    throw new Error(IMPLICIT_ON_OCCT);
  };
  // Its frame report meshes nothing, so OCCT runs it like Manifold does.
  const frameReport = (spec) => implicitFrames(spec, { images });
  // k.subdiv is mesh-native too (a subdivision surface is a triangle mesh); a cage is
  // plain data, so OCCT hands one out like Manifold does.
  //
  // The one exception is the STEP switch (`_exactSubdiv`), on only while buildStepFile
  // builds a sub-part: then the cage's limit surface is built as exact bicubic faces sewn
  // into a solid (occt-subdiv.js). Everywhere else (preview, STL, 3MF, the CLI, a
  // `meta.backend: "occt"` pin) it throws SUBDIV_ON_OCCT as before. A boot path with no
  // raw OCCT instance refuses the same way. The exact solid's key ("subdiv-exact") is one
  // the switch-off path never makes; subdivSolid's warning lives beside the cached value
  // and is recorded again on every hit, as Manifold's subdiv does. Strokes (`detail`) have no
  // exact surface: refused by name, or the export would keep the smooth body, which is within
  // its volume check of one with shallow strokes.
  let exactSubdiv = false;
  const subdivWarnings = new WeakMap();   // cached solid -> its warning (string | null)
  const subdiv = (cage, options) => {
    if (!exactSubdiv || !occtInstance) throw new Error(SUBDIV_ON_OCCT);
    if (!isCage(cage)) throw new Error("subdiv: expected a cage from k.cage(...)");
    const snapshot = cage.snapshot();
    if (readStrokes(options, snapshot)) throw new Error("subdiv: k.subdiv with detail has no exact surface");
    const key = h("subdiv-exact", snapshot);
    const solid = cached(key, () => {
      const { shape, warning } = subdivSolid(occtInstance, snapshot);
      const value = wrap(new replicad.Solid(shape), [], key);
      subdivWarnings.set(value, warning);
      return value;
    });
    const warning = subdivWarnings.get(solid);
    if (warning) recordWarning(warning);
    return solid;
  };
  // solidProblem judges one TopoDS_Solid, but replicad hands a boolean's result back as a
  // Compound (a box cut from a box included). So a compound is judged by the solids in it:
  // at least one, every one closed and valid, and no face lying outside them.
  const solidProblemOf = (shape) => {
    const oc = occtInstance;
    if (!oc) return "not a valid solid";   // no raw instance: nothing exact was built to judge
    const E = oc.TopAbs_ShapeEnum;
    if (!shape || shape.IsNull() || shape.ShapeType() !== E.TopAbs_COMPOUND) return solidProblem(oc, shape);
    const loose = new oc.TopExp_Explorer(shape, E.TopAbs_FACE, E.TopAbs_SOLID);
    try { if (loose.More()) return "not a valid solid"; } finally { loose.delete(); }
    // Each solid is judged alone, so a compound of overlapping solids passes: the volume
    // gate in export-models.js (buildStepFile) is the guard against that.
    const solids = new oc.TopExp_Explorer(shape, E.TopAbs_SOLID, E.TopAbs_SHAPE);
    try {
      let n = 0;
      for (; solids.More(); solids.Next()) {
        n++;
        const one = solids.Current();
        try {
          const problem = solidProblem(oc, one);
          if (problem) return problem;
        } finally { one.delete(); }
      }
      return n === 0 ? "not a valid solid" : null;
    } finally { solids.delete(); }
  };

  const kernel = finishKernel({
    cylinder, // boredCylinder: the kernel front's default composition is exactly right here
    box: (min, max) => cached(h("box", min, max), () => wrap(makeBox(min, max), [], h("box", min, max))),
    roundedBox,
    prism, extrude, revolve, loft: loftOp, sweep, helixSweptTube, heightfield, implicit, implicitFrames: frameReport,
    cage: (opts) => createCage(opts), subdiv,
    mesh: () => { throw new Error(MESH_ON_OCCT); },
    sphere: (r) => cached(h("sphere", r), () => wrap(makeSphere(r), [], h("sphere", r))),
    union: (solids) => {
      const key = h("union", solids.map((s) => s._hash));
      return judgedCache(key, () => {
        const ms = solids.map((s) => s._mat());
        guardBoolean("union", ms.map((m) => m._s));
        return wrap(
          judge("union", ms.map((m) => m._s), () => ms.slice(1).reduce((acc, m) => boolean("fuse", acc, m._s), ms[0]._s.clone())),
          ms.flatMap((m) => cloneLabels(m._labels)),
          key,
        );
      });
    },
    // Internal: kernel-front's steered loftSmooth (see loftAligned).
    _loftAligned: loftAligned,
    // Union WITHOUT the coincidence guard — for kernel-front compositions that
    // are audited fixes for the guarded failure (k.tappedBore's bore ∪ thread,
    // whose flank chord-bands deliberately hug the bore wall they overlap;
    // measured safe at 3.0s where the tangent form never finishes). `_`-prefixed:
    // not part of the public kernel surface, and part authors never see it.
    // Same cache key as union — the geometry is identical either way.
    _trustedUnion: (solids) => {
      const key = h("union", solids.map((s) => s._hash));
      return judgedCache(key, () => {
        const ms = solids.map((s) => s._mat());
        // Trusted skips the PRE-check only; the result is judged like any union —
        // the volume gate is precisely what proves the trusted composition worked.
        // Labelled for what it is: the author never wrote this union, so a refusal
        // here means the framework's own audited composition broke on this kernel.
        return wrap(
          judge("union", ms.map((m) => m._s), () => ms.slice(1).reduce((acc, m) => boolean("fuse", acc, m._s), ms[0]._s.clone()),
            "k.tappedBore's bore ∪ thread union (the framework's own composition — report this)"),
          ms.flatMap((m) => cloneLabels(m._labels)),
          key,
        );
      });
    },
    shape2d,
    // Backend-internal region adapter: the shared native engine (contour-offset.js)
    // that Shape2D.offset itself runs on — published here for callers that want the
    // region-in/region-out form directly. `_`-prefixed — not part of the public kernel
    // surface.
    _offsetRegions: offsetRegions,
    // Our own writer, not replicad's exportSTEP, so colours come out right (see
    // occt-step.js). `color` per body is optional; jobs.js passes the sub-part's
    // printColor, the same colour its .3mf object gets.
    toSTEP: async (named) => writeStep(replicad, named.map(({ name, solid, color, mesh }) => ({ name, shape: solid._mat()._s, color, mesh }))),
    // Imported geometry, registered pre-build by the framework via `_registerImport`
    // (ensureImports, Task 8). Every call clones the master shape — replicad ops
    // consume their operands, and the master must never be handed out directly, or
    // a second `import(name)` call would see the first caller's transform.
    import: (name) => {
      const e = imports.get(name);
      if (!e) throw new Error(`import: unknown import "${name}" — declare it in the part's \`imports\` field`);
      if (e.error) throw e.error; // lazy: unusable-format entries fail at use, not at registration
      return wrap(e.shape.clone(), [], h("import", name, e.digest));
    },
    // Side-channel (underscore = off-contract, probe-invisible). Registration is
    // TOTAL — it never throws for an unusable format (e.g. an STL/3MF import on
    // this backend); an `{error}` entry is stored verbatim and thrown by
    // `import(name)` above at call time (spec: "Registration is total; errors are
    // lazy"). Re-registering the same name+digest is a no-op EXCEPT an error entry
    // is always upgradable (the post-crossover retry depends on this — see
    // `_importDigest`).
    _registerImport: async ({ name, digest, step, error }) => {
      const prev = imports.get(name);
      if (!prev?.error && prev?.digest === digest) return; // error entries are always upgradable
      if (error) { imports.set(name, { error, digest }); return; }
      // A STEP the reader refuses, or an OCCT exception out of its transfer,
      // leaves here labelled with the import's name and size. The latter
      // reaches JavaScript as a WebAssembly.Exception with no message
      // (kernel-error.js), and its C++ type and what() are read BEFORE
      // anything else runs on the kernel.
      let shape;
      try { shape = await importSTEP(new Blob([step])); }
      catch (e) { throw labelImportFailure({ name, bytes: step?.byteLength, error: e, evidence: throwEvidence(e) }); }
      imports.set(name, { shape, digest });
    },
    // Registration memo: undefined for an error entry, so a later registration with
    // the same digest can upgrade it rather than being treated as a no-op repeat.
    _importDigest: (name) => { const e = imports.get(name); return e?.error ? undefined : e?.digest; },
    // What the kernel's heap can say about a value OCCT threw (kernel-error.js):
    // the job loop asks this when a build throws something that is not an Error.
    _throwEvidence: throwEvidence,
    // Depth-map grids, registered pre-build by the framework via `_registerImage`
    // (ensureImages). Unlike imports there is no per-format error entry: every
    // backend can consume a normalized grid, so registration never fails.
    _registerImage: ({ name, digest, width, height, data }) => {
      images.set(name, { digest, width, height, data });
    },
    _imageDigest: (name) => images.get(name)?.digest,
    // Drop every registered name NOT in `keep` (a Set) — see the identical
    // comment on the Manifold backend's `_pruneImages` for why this exists.
    _pruneImages: (keep) => {
      for (const name of [...images.keys()]) if (!keep.has(name)) images.delete(name);
    },
    // Declared numeric data files (data-store.js), registered pre-build by ensureData.
    data: dataStore.read,
    _registerData: dataStore.register,
    _dataDigest: dataStore.digest,
    _pruneData: dataStore.prune,
    _acceptsStep: true,
    // The STEP switch for k.subdiv (see `subdiv` above): buildStepFile turns it on around
    // each sub-part build and off in a finally. Plain kernel state; nothing else sets it.
    _exactSubdiv: (on) => { exactSubdiv = on === true; },
    // Why a built solid would not make a valid STEP body: null for a closed valid solid,
    // else a short reason (occt-subdiv.js solidProblem, on the materialized shape).
    // A boolean's Compound is judged by its solids (solidProblemOf above).
    _solidProblem: (solid) => solidProblemOf(solid._mat()._s.wrapped),
    beginSubPart: (name) => cache.begin(name),
    endSubPart: () => cache.end(),
    sweepCache: () => cache.sweep(),
    dropCache: () => cache.clear(),
    cacheStats: () => cache.stats(),
    resetCacheStats: () => cache.resetStats(),
    // Drain the feature-skip warnings recorded since the last drain — the
    // Manifold backend's channel, mirrored (see occt-repair.js for the sources).
    takeBuildWarnings: () => { profileWarner.reset(); return buildWarnings.splice(0); },
    // Internal: the recorder shared, backend-neutral helpers report through
    // (rim-bevel, roundedBox's clamp, Shape2D corner-op clamps).
    _recordWarning: recordWarning,
    // Internal: the profile-validity warner the kernel front's `warn` slot calls.
    _warnProfile: profileWarner.warn,
  });
  return kernel;
}
