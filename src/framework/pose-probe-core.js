// Geometry-free pose probe: run a subpart's build()+place() against a stub kernel
// whose token solids carry (a) a content-hash chain built with the shared h() and
// (b) pending rigid pose steps, mirroring the backends' pose-lazy bookkeeping.
// The fast path compares probe results ACROSS PARAM CHANGES ONLY — probe hashes
// are never compared to backend hashes, so they only need to be stable and to
// fold every geometry-affecting argument.
//
// Trust model (applies PER SCOPE — "full" = build+place, "build" = build alone,
// "place" = place() alone on a canonical token whose rigidity test is its hash
// staying CANONICAL): any query op (boundingBox/volume/…) during a build marks that
// subpart untrusted — a query result could feed geometry OR pose, and the probe
// returns dummies, so neither hash stability nor pose values can be believed.
// A FUNCTION passed as (or nested inside) an op argument is untrusted for the
// same reason the OCCT backend refuses to hash function selectors (see `selKey`
// in occt-backend.js): a closure like `(e) => e.inDirection([0,0,p.z])` has the
// same source text at every value of `p.z`, so hashing it would hold baseHash
// stable while the real geometry changed — precisely the false-positive the fast
// path must never make. Untrusted subparts simply take the normal regen path.
// k.data has no file to read here, so it refuses (DATA_IN_DRY_RUN) and marks the session at
// that moment: a build that swallows the error took its no-data branch, which says nothing
// about the real one. Handed the data, it answers for real and costs no trust.
import { placeOf } from "./sub-part-views.js";
import { h } from "./geometry/solid-hash.js";
import { stripFrames } from "./geometry/implicit/call-id.js";
import { addSugar } from "./geometry/solid-sugar.js";
import { SOLID_OPS, SOLID_OPTIONAL_OPS, SHAPE2D_OPS, OCCT_ONLY_OPS } from "./geometry/kernel.js";
import { MAX_PROBE_OPS, ProbeRunawayError } from "./geometry/probe.js";
import { createCage, isCage } from "./geometry/subdiv/cage.js";
import { cageKey, readStrokes, strokedSolidKey } from "./geometry/subdiv/stroke-read.js";
import { meshKey } from "./geometry/surface-mesh.js";
import { MAX_TIED_CAGES } from "./geometry/subdiv/ties.js";
import { createDryRunData } from "./geometry/data-store.js";

// The fixed hash a place-scope probe starts from; a rigid place() leaves it unchanged.
export const CANONICAL = h("canonical");

const NAN3 = () => [NaN, NaN, NaN];

function makeProbeSession(data) {
  const state = { count: 0, queried: false, unhashable: false, dataRefused: false, strokesRefused: false, implicitSpecs: [], cages: [] };
  const tick = () => { if (++state.count > MAX_PROBE_OPS) throw new ProbeRunawayError(`pose probe exceeded ${MAX_PROBE_OPS} ops`); };

  // Queries return dummies AND poison trust (see module comment).
  const QUERY_DUMMIES = {
    boundingBox: () => ({ min: NAN3(), max: NAN3() }), // addSugar derives center/size
    volume: () => NaN,
    genus: () => NaN,
    isEmpty: () => false,
    area: () => NaN,
    toRegions: () => [],
    simple: () => ({ outer: [[NaN, NaN]], holes: [] }),
    distanceTo: () => ({ distance: NaN, a: [NaN, NaN], b: [NaN, NaN], overlap: false }),
    toMesh: () => ({ positions: new Float32Array(9), normals: new Float32Array(0), triangles: 1, edges: new Float32Array(0) }),
    toSTL: () => new ArrayBuffer(0),
    toIndexedMesh: () => ({ positions: new Float32Array(9), indices: new Uint32Array(3) }),
  };

  // Operand tokens fold into a hash key by their own (pose-folded) hash; plain
  // data canonicalizes via h(). Functions can't be hashed at all (see the module
  // comment), so they poison trust AND get a per-call unique key — belt and
  // braces, so the hash can't collide even before the trust check is consulted.
  //
  // The walk mirrors h()'s `canon` exactly (array → elements, other object → own
  // enumerable values), because a function nested inside an options object —
  // `fillet({ r, edges: (e) => … })`, the normal calling convention — is reached
  // by canon, not by the top-level argument check.
  let unhashable = 0;
  const argKey = (a) => {
    if (a && a.__poseToken) return a.__folded();
    if (typeof a === "function") { state.unhashable = true; return `fn#${unhashable++}`; }
    if (Array.isArray(a)) return a.map(argKey);
    if (a && typeof a === "object") return Object.fromEntries(Object.keys(a).map((k) => [k, argKey(a[k])]));
    return a;
  };

  // Skinning flags (tokens only; never hashed): `_implicit` — derived from any k.implicit
  // result; `_specSpace` — the token is still exactly what k.implicit-spec space describes
  // (an implicit result, or a union of such unposed results and plain solids). A subdivision
  // body is a plain solid to these two.
  // Cage flags, the same idea for k.subdiv(cage): `_cage` — derived from any k.subdiv result;
  // `_cageSpace` — the token is still made of cages' smooth surfaces where the cages put them:
  // a subdiv result itself, or a union of such results and plain solids, or one cut by plain
  // solids, or any of these with a label (which names faces and moves none; the backend's
  // ties survive it, test/cage-deform-multi.test.js).
  // Plain means neither an implicit nor a cage result. Kept apart from `_specSpace` so a cage
  // changes no answer the implicit path gave before cages had one.
  const tokensIn = (args) => args.flat(1).filter((a) => a && a.__poseToken);
  const plain = (o) => !o._implicit && !o._cage;
  const inCageSpace = (o) => o._cageSpace && o._pose.length === 0;
  const flagsFor = (op, operands) => {
    const _implicit = operands.some((o) => o._implicit);
    const _specSpace = op === "union" && operands.every((o) => (o._specSpace && o._pose.length === 0) || !o._implicit);
    const _cage = operands.some((o) => o._cage);
    const _cageSpace = _cage && (op === "union"
      ? operands.every((o) => inCageSpace(o) || plain(o))
      : (op === "cut" || op === "cutAll" || op === "label") && inCageSpace(operands[0]) && operands.slice(1).every(plain));
    return { _implicit, _specSpace, _cage, _cageSpace };
  };

  // The SHAPE hash rides beside the hash: built identically, except a k.implicit call's spec
  // is hashed without its `frames` (stripFrames), so it is stable across a frames-only drag
  // and moves with anything else the build made. Functions already poison trust via argKey.
  // The CAGE SHAPE hash is a second one for cage bodies: built identically, except a
  // k.subdiv(cage) call is hashed by the cage's faces (topologyKey) and not its points, and
  // its strokes without their amounts, so it is stable across a drag that moves only those.
  // Two hashes, not one, because the implicit path treats a cage as a plain solid whose
  // points are part of its shape.
  const keyBy = (fold) => {
    const key = (a) => {
      if (a && a.__poseToken) return a[fold]();
      if (typeof a === "function") return "fn";
      if (Array.isArray(a)) return a.map(key);
      if (a && typeof a === "object") return Object.fromEntries(Object.keys(a).map((k) => [k, key(a[k])]));
      return a;
    };
    return key;
  };
  const shapeKey = keyBy("__foldedShape");
  const cageShapeKey = keyBy("__foldedCageShape");

  function token(hash, pose, flags = {}, shape = hash, cageShape = shape) {
    const folded = () => (pose.length ? h("posed", hash, pose) : hash);
    const foldedShape = () => (pose.length ? h("posed", shape, pose) : shape);
    const foldedCageShape = () => (pose.length ? h("posed", cageShape, pose) : cageShape);
    const foldOp = (op) => (...args) => {
      tick();
      return token(h(op, folded(), ...args.map(argKey)), [], flagsFor(op, [t, ...tokensIn(args)]),
        h(op, foldedShape(), ...args.map(shapeKey)), h(op, foldedCageShape(), ...args.map(cageShapeKey)));
    };
    const t = {
      __poseToken: true,
      __folded: folded,
      __foldedShape: foldedShape,
      __foldedCageShape: foldedCageShape,
      _shape: shape,
      _cageShape: cageShape,
      _hash: hash,
      _pose: pose,
      _implicit: !!flags._implicit,
      _specSpace: !!flags._specSpace,
      _cage: !!flags._cage,
      _cageSpace: !!flags._cageSpace,
      // The rigid vocabulary stays out of the hash: recorded as pending steps,
      // exactly like the OCCT backend's pose-lazy wrap. All transform sugar
      // (rotateAbout/along/at/rotateX…) composes onto these via addSugar.
      translate: (v) => { tick(); return token(hash, [...pose, { t: "translate", v }], flags, shape, cageShape); },
      rotate: (deg, center, axis) => { tick(); return token(hash, [...pose, { t: "rotate", deg, center, axis }], flags, shape, cageShape); },
      clone: () => t, // tokens are immutable — sharing is safe
      // regions() is a data-returning query in disguise: on a real backend the
      // scission ARRAY LENGTH is param-dependent data, so a build branching on
      // `regions().length` could hold baseHash stable while geometry changed.
      // It therefore poisons trust like any other query; the single token is
      // still returned so op chains on regions()[0] don't crash mid-probe.
      regions: () => { tick(); state.queried = true; return [token(h("regions", folded()), [], { _implicit: t._implicit, _cage: t._cage }, h("regions", foldedShape()), h("regions", foldedCageShape()))]; },
    };
    for (const [op, dummy] of Object.entries(QUERY_DUMMIES))
      t[op] = (...a) => { tick(); state.queried = true; return dummy(...a); };
    // Every other contract op folds pose + args into a fresh hash. Generated from
    // the kernel-contract lists so new ops can never silently drift out of the probe.
    for (const op of [...SOLID_OPS, ...SOLID_OPTIONAL_OPS, ...SHAPE2D_OPS, ...OCCT_ONLY_OPS])
      t[op] ??= foldOp(op);
    return addSugar(t);
  }

  // Kernel: catch-all factory — any op makes a fresh token hashed from its args.
  const readData = createDryRunData(data, () => { state.dataRefused = true; });
  const kernelQueries = {
    toSTEP: () => Promise.resolve(new ArrayBuffer(0)),
    cleanup: () => {}, beginSubPart: () => {}, endSubPart: () => {},
    cacheStats: () => ({ hits: 0, misses: 0 }), resetCacheStats: () => {},
    // A REAL cage: plain data a build edits and reads back (c.centroid(…)) with the numbers
    // the real build gets, so reading it poisons no trust. k.subdiv hashes its state below.
    cage: (opts) => { tick(); return createCage(opts); },
    data: (name) => { tick(); return readData(name); },
  };
  const ignore = (key) => typeof key !== "string" || key === "then" || key === "toJSON" || key[0] === "_";
  const kernel = new Proxy({}, {
    get(_t, key) {
      if (ignore(key)) return undefined;
      if (key in kernelQueries) return kernelQueries[key];
      return (...args) => {
        tick();
        if (key === "subdiv" && isCage(args[0])) {
          // The cage's state at the call, not the cage object (whose methods would read as
          // unhashable functions). A non-cage argument hashes as usual below; the real build
          // reports it. No _implicit flag: a subdivision body has nothing to skin. The
          // snapshot is a fresh copy, so later edits to the cage in this build leave it be.
          const snap = args[0].snapshot();
          state.cages.push(snap);
          // Strokes are read as the kernel reads them (options it refuses throw here too), and
          // every one is in the hash. The cage's shape keeps what a drag cannot follow: where
          // they lie and their form, not their amounts (stroke-read.js's strokedKey).
          let strokes;
          try { strokes = readStrokes(args[1], snap); } catch (e) { state.strokesRefused = true; throw e; }
          const cageHash = strokes ? strokedSolidKey(snap, "probe", strokes) : h(key, snap);
          if (strokes) snap.strokes = strokes;
          return token(cageHash, [], { _cage: true, _cageSpace: true }, cageHash, h(key, cageKey(snap)));
        }
        // A k.mesh surface can be hundreds of thousands of numbers: key it on their bits.
        if (key === "mesh") return token(h(key, meshKey(args[0])), []);
        const hash = h(key, ...args.map(argKey));
        if (key === "implicit") {
          state.implicitSpecs.push(args[0]);
          const shape = h(key, shapeKey(stripFrames(args[0])), ...args.slice(1).map(shapeKey));
          return token(hash, [], { _implicit: true, _specSpace: true }, shape, h(key, ...args.map(cageShapeKey)));
        }
        return token(hash, [], flagsFor(key, tokensIn(args)), h(key, ...args.map(shapeKey)), h(key, ...args.map(cageShapeKey)));
      };
    },
  });

  return { kernel, state, token };
}

const finiteVec = (v) => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);
const stepsFinite = (steps) => steps.every((st) =>
  st.t === "translate"
    ? finiteVec(st.v)
    : Number.isFinite(st.deg) && finiteVec(st.center) && finiteVec(st.axis));

// Probe ONE sub-part at explicit params/purpose. The shared primitive under
// probePoses (pose-probe.js) and the lint place/animation rules — kept free of
// jobs.js imports so the lint import closure stays pure (test/lint-purity.test.js).
// Never throws; a failing/queried/weird sub-part yields { trusted: false }, and one whose
// build or place() threw (the catch below) also carries `threw: true`. One that asked for
// k.data and was refused it, whether or not the error escaped, carries `dataRefused: true`.
// `data` (the Map resolveData returns) is what k.data reads instead.
// scope: "full" (build then place), "build" (build only), "place" (place() on a
// canonical token; no build runs, so a querying build is irrelevant). In place
// scope a readable but reshaping place() (scale/mirror/union) returns
// { trusted: false, baseHash, pose } with baseHash !== CANONICAL — see Ruling A.
//
// Outside place scope the result also carries: implicitSpecs and skinnable (the implicit
// skin drag), cages (each k.subdiv call's cage snapshot, in call order, with its lowered
// `strokes` when the call draws some) and cagePosable
// (the build result is its cages' smooth surfaces where the cages put them: in cage space,
// unposed, one cage to MAX_TIED_CAGES, no creases, no k.implicit), and shapeHash, the build less what a pose
// drag moves: every spec's frames for an implicit build, the cages' points and their strokes'
// amounts for any other. baseHash always holds everything, points and strokes included.
export function probeSubPartPose(sp, { view, purpose = "display", p, d }, { scope = "full", data } = {}) {
  let session;
  const refusal = () => (session?.state.dataRefused ? { dataRefused: true } : {});
  try {
    session = makeProbeSession(data);
    const { kernel, state, token } = session; // fresh op budget + trust per subpart
    const place = placeOf(sp);
    if (scope === "place") {
      let s = token(CANONICAL, []);
      if (!place) return { trusted: true, baseHash: CANONICAL, pose: [] };
      s = place(s, { view, purpose, p, d });
      if (!(s && s.__poseToken) || state.queried || state.unhashable || !stepsFinite(s._pose)) return { trusted: false };
      return { trusted: s._hash === CANONICAL, baseHash: s._hash, pose: s._pose };
    }
    let s = sp.build(kernel, p, d);
    // Skinnable is judged on the BUILD result, before place() moves it.
    const implicitSpecs = state.implicitSpecs;
    const skinnable = !!(s && s.__poseToken && s._specSpace && s._pose.length === 0 && implicitSpecs.length > 0);
    const { cages } = state;
    const cagePosable = !!(s && s.__poseToken && s._cageSpace && s._pose.length === 0
      && cages.length >= 1 && cages.length <= MAX_TIED_CAGES && implicitSpecs.length === 0
      && !cages.some((c) => c.creases?.length));
    const shapeHash = s && s.__poseToken ? (implicitSpecs.length > 0 ? s._shape : s._cageShape) : undefined;
    if (scope === "full" && place) s = place(s, { view, purpose, p, d });
    const ok = s && s.__poseToken && !state.queried && !state.unhashable && !state.dataRefused && stepsFinite(s._pose);
    const found = { implicitSpecs, skinnable, cages, cagePosable, shapeHash, ...refusal() };
    return ok ? { trusted: true, baseHash: s._hash, pose: s._pose, ...found } : { trusted: false, ...found };
  } catch {
    // `threw`: this is the one untrusted answer that means the build failed at these params
    // (the cage drag holds such a pose as invalid; any other untrusted answer only means the
    // probe cannot follow the change) — unless `dataRefused` says it was only refused its data,
    // or `strokesRefused` that k.subdiv refused its surface strokes, which are no pose.
    return { trusted: false, threw: true, ...refusal(), ...(session?.state.strokesRefused ? { strokesRefused: true } : {}), implicitSpecs: [], skinnable: false, cages: [], cagePosable: false, shapeHash: undefined };
  }
}

// For telling two EDITS of a part apart (view-after-edit.js), where the probes above tell
// two params apart: a sub-part's build runs once, then `signer(view)` is a string that
// changes when the piece or its place in that view does. The stub kernel numbers functions
// and answers queries the same way every time, so an untrusted build still signs; its
// source text goes in beside the hash, for what those two cannot show. Never throws.
export function createSubPartSigner(sp, { p, d }) {
  const { kernel, state } = makeProbeSession();
  const unsure = () => state.queried || state.unhashable || state.dataRefused;
  let built = null;
  try { built = sp.build(kernel, p, d); } catch { /* signed by its text below */ }
  const ok = !!built?.__poseToken;
  const buildText = ok && !unsure() ? "" : String(sp.build);
  const place = placeOf(sp);
  return (view) => {
    if (!place) return h("piece", ok ? built.__folded() : "", buildText);
    const placeText = () => String(typeof sp.place === "function" ? sp.place : "") + String(sp.views?.[view] ?? "");
    state.queried = state.unhashable = state.dataRefused = false; // this placement's own, whichever view came before
    let placed = null;
    try { placed = ok ? place(built, { view, purpose: "display", p, d }) : null; } catch { /* as above */ }
    const folded = placed?.__poseToken ? placed.__folded() : "";
    return h("piece", folded, buildText, folded && !unsure() ? "" : placeText());
  };
}
