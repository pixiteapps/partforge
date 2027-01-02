// The implicit engine on the native core (native/implicit_eval.cpp, …) — a
// SESSION per meshing run: the part's textures and emitted programs live in
// WebAssembly memory and every stage runs there, bit for bit what the JS in
// geometry/implicit/ computes (test/implicit-native-*.test.js hold each stage).
//
// Failure is contained (core.js): a trap or a failed allocation poisons the
// instance and the call throws CORE_FAULT, which the caller catches to run the
// JS instead. A REFUSAL (bad input, a texture or program the core will not take)
// is not a fault: it throws an Error coded CORE_REFUSED and the instance stays
// usable. Memory views are re-read after every call into the module, since any
// call may grow (and so detach) its memory.
//
// meshImplicitCore runs a whole meshImplicit on one session; implicit/index.js
// dispatches to it when the core is on.
import { compiledFormula, MAX_COMPILED } from "./formula-jit.js";
import { fullCore, countRefusedMesh, OUT_OF_MEMORY, poisonCore, releaseIfIdle } from "./core.js";
import { CLEANUP, guardCos2 } from "../geometry/implicit/cleanup.js";
import { DETAIL_STRIDE, flattenDetail } from "../geometry/implicit/detail.js";
import { implicitResult } from "../geometry/implicit/result.js";
import { clearance, CREASE_SNAP, CREASE_TOL, DETAIL_SEAM_FADE } from "../geometry/implicit/contact.js";
import { LEAF, leafKeys } from "../geometry/implicit/sparse.js";

const isFault = (err) => (typeof WebAssembly === "object" && err instanceof WebAssembly.RuntimeError) || err?.message === OUT_OF_MEMORY;
const isNumbers = (a) => ArrayBuffer.isView(a) || Array.isArray(a);
const isInt32 = (v) => Number.isInteger(v) && v >= -0x80000000 && v <= 0x7fffffff;
const LEAF_SAMPLES = 125;   // (LEAF + 1)³, sparse.js's LEAF = 4
const NORMALS_PER_TRI = 21; // mesh-field.js's NORMALS_PER_TRI (the C++'s too)
const MAX_OWNER_K = 127;    // contact.js's MAX_OWNER_K (the C++'s too)

/** Thrown when the core faulted (or is already poisoned): run the JS path instead. */
export const CORE_FAULT = Object.freeze(new Error("partforge core: the implicit session faulted"));

/** The code on every refusal (bad input, or something the core will not take): not a fault. */
export const CORE_REFUSED = "CORE_REFUSED";
const refusal = (message) => Object.assign(new Error(message), { code: CORE_REFUSED });

export class NativeSession {
  #detailIndex = new WeakMap();   // flattenDetail programs array → their session program indices
  #leafCount = 0;                 // leaves in the last owner sample (leafOwners)

  constructor(c) {
    this.c = c;
    this.io = 0;      // one block: X, Y, Z, out — `cap` doubles each, reused across eval calls
    this.cap = 0;
    this.id = this.#call(() => c.x.ip_session_create());
    // The core numbers sessions from 1 and an allocation failure inside it traps
    // (a fault, above), so 0 is a refusal from an instance that will not open one.
    if (!this.id) throw refusal("implicit: the core would not open a session");
    c.live++;         // a live session pins its instance, like a core BVH
  }

  // Runs `fn` against the module. A trap or a failed allocation poisons the
  // instance and becomes CORE_FAULT; anything else is rethrown untouched.
  #call(fn) {
    const c = this.c;
    if (c.poisoned) throw CORE_FAULT;
    try {
      return fn();
    } catch (err) {
      if (!isFault(err)) throw err;
      poisonCore(c, err);
      throw CORE_FAULT;
    }
  }

  /** A makeTexture() result ({ width, height, data: Float32Array }); returns its slot. */
  addTexture(t) {
    const { c } = this;
    if (!(t?.data instanceof Float32Array) || !Number.isInteger(t.width) || !Number.isInteger(t.height) || t.data.length !== t.width * t.height) {
      throw refusal("implicit: a texture needs integer width × height float32 texels");
    }
    const slot = this.#call(() => {
      const ptr = c.copyIn(t.data);
      try {
        return c.x.ip_tex_add(this.id, t.width, t.height, ptr);
      } finally {
        if (ptr) c.x.free(ptr);
      }
    });
    if (slot < 0) throw refusal(`implicit: the core refused a ${t.width}×${t.height} texture`);
    return slot;
  }

  /**
   * A buildMeshField() result (mesh-field.js: `bvh.vertices`, 9 per triangle in mesh order,
   * `tris`, `normals`, 21 per triangle); returns its slot. The session builds its own BVH
   * over the vertices (as doubles: a float32 soup converts exactly, and bvh.cpp's tree over
   * the same values is the JS's tree) and frees it when the session is destroyed.
   */
  addMesh(field) {
    const { c } = this;
    const V = field?.bvh?.vertices, N = field?.normals, tris = field?.tris;
    if (!Number.isInteger(tris) || tris < 1 || !(V instanceof Float32Array || V instanceof Float64Array) || V.length !== tris * 9
      || !(N instanceof Float64Array) || N.length !== tris * NORMALS_PER_TRI) {
      throw refusal(`implicit: a mesh field needs tris ≥ 1, 9 float vertex coordinates and ${NORMALS_PER_TRI} float64 normals per triangle`);
    }
    const verts = V instanceof Float64Array ? V : Float64Array.from(V);
    const slot = this.#call(() => {
      let pv = 0, pn = 0;
      try {
        pv = c.copyIn(verts);
        pn = c.copyIn(N);
        return c.x.ip_mesh_field_add(this.id, pv, tris, pn);
      } finally {
        if (pv) c.x.free(pv);
        if (pn) c.x.free(pn);
      }
    });
    if (slot < 0) throw refusal(`implicit: the core refused a mesh field of ${tris} triangles`);
    return slot;
  }

  /** A shared formula (program.js's formulaTable, `prog`), for the programs' CALL ops; returns its slot. */
  addFormula({ prog, expr }) {
    const { c } = this, slot = this.#add("ip_formula_add", prog);
    const fast = slot < 0 || slot >= MAX_COMPILED ? null : compiledFormula(c, expr);
    if (fast) this.#call(() => {
      const ptr = c.copyIn(fast.consts);
      try { c.x.ip_formula_compiled(this.id, slot, fast.index, ptr, fast.consts.length); } finally { if (ptr) c.x.free(ptr); }
    });
    return slot;
  }

  /** The tables a compiled tree's programs read, in slot order: textures (and their `meshes` and `formulas`). */
  addTables(textures) {
    textures.forEach((t, i) => { if (this.addTexture(t) !== i) throw refusal("implicit: the core numbered a texture out of plan order"); });
    (textures.meshes ?? []).forEach((f, i) => { if (this.addMesh(f) !== i) throw refusal("implicit: the core numbered a mesh field out of plan order"); });
    (textures.formulas ?? []).forEach((f, i) => { if (this.addFormula(f) !== i) throw refusal("implicit: the core numbered a formula out of plan order"); });
  }

  /** Grows the memory by `bytes` ahead of many small allocations (a refused growth is no fault: they then grow it themselves). */
  reserve(bytes) {
    if (bytes > 1 << 20) try { this.c.x.memory.grow(Math.ceil((bytes * 1.35) / 65536)); } catch { /* as before */ }
  }

  /** An emitted program (program.js's Float64Array format); returns its index. */
  addProgram(prog) {
    return this.#add("ip_prog_add", prog);
  }

  #add(fn, prog) {
    const { c } = this;
    if (!(prog instanceof Float64Array)) throw refusal("implicit: a program is a Float64Array");
    return this.#call(() => {
      const ptr = c.copyIn(prog);
      try {
        return c.x[fn](this.id, ptr, prog.length);
      } finally {
        if (ptr) c.x.free(ptr);
      }
    });
  }

  /** evalBatch(prog, textures, X, Y, Z, out) on the core: a fresh Float64Array of field values. */
  eval(progIndex, X, Y, Z) {
    const { c } = this;
    if (!Number.isInteger(progIndex) || !isNumbers(X) || !isNumbers(Y) || !isNumbers(Z)) throw refusal("implicit: eval takes a program index and X, Y, Z number arrays");
    const n = X.length;
    if (Y.length !== n || Z.length !== n) throw refusal("implicit: X, Y and Z must be the same length");
    let rc = 0;
    const out = this.#call(() => {
      if (n === 0) {   // still checks the program; no buffers needed
        rc = c.x.ip_eval(this.id, progIndex, 0, 0, 0, 0, 0);
        return new Float64Array(0);
      }
      if (n > this.cap) {
        if (this.io) c.x.free(this.io);
        this.io = 0;
        this.cap = 0;
        this.io = c.alloc(n * 32);
        this.cap = n;
      }
      const base = this.io, cap = this.cap;
      const f64 = new Float64Array(c.x.memory.buffer, base, cap * 4);
      f64.set(X, 0); f64.set(Y, cap); f64.set(Z, 2 * cap);
      rc = c.x.ip_eval(this.id, progIndex, base, base + cap * 8, base + cap * 16, n, base + cap * 24);
      return rc === 0 ? c.copyOut(Float64Array, base + cap * 24, n) : null;
    });
    if (rc !== 0) throw refusal(`implicit: the core refused program ${progIndex} (malformed, or a texture or mesh slot it lacks)`);
    return out;
  }

  /**
   * evalBatchContact(prog, textures, X, Y, Z, out, cap) on the core: a fresh Float64Array of
   * field values (evalBatch's), and the contact op's capture written into `cap` with
   * evalBatchContact's contract — K the child count; whichever of `owner` (TEST-ONLY: no
   * production stage asks for it, the meshing stages read `piece`), `piece` (per point)
   * and `cuts`, `shares` (per point × K) are present are filled (−1 / +Infinity, the whole
   * array, as evalBatchContact fills it) and then written for the first N points.
   */
  evalContact(progIndex, X, Y, Z, cap) {
    const { c } = this;
    if (!Number.isInteger(progIndex) || !isNumbers(X) || !isNumbers(Y) || !isNumbers(Z)) throw refusal("implicit: evalContact takes a program index and X, Y, Z number arrays");
    const n = X.length, K = cap?.K;
    if (Y.length !== n || Z.length !== n) throw refusal("implicit: X, Y and Z must be the same length");
    if (!Number.isInteger(K) || K < 1 || K > MAX_OWNER_K) throw refusal(`implicit: evalContact's cap.K must be an integer 1..${MAX_OWNER_K}`);
    const want = ["owner", "piece", "cuts", "shares"].filter((k) => cap[k]);
    for (const k of want) {
      if (!ArrayBuffer.isView(cap[k]) || cap[k].length < (k === "owner" || k === "piece" ? n : n * K)) throw refusal(`implicit: evalContact's cap.${k} is too short`);
    }
    let rc = 0;
    const out = this.#call(() => {
      // One block: X, Y, Z, out (n doubles each), cuts, shares (n·K doubles each), owner, piece (n int32 each).
      const nk = n * K, base = c.alloc(Math.max(8, n * 32 + (cap.cuts ? nk * 8 : 0) + (cap.shares ? nk * 8 : 0) + (cap.owner ? n * 4 : 0) + (cap.piece ? n * 4 : 0)));
      try {
        let at = base + n * 32;
        const pCuts = cap.cuts ? at : 0; at += cap.cuts ? nk * 8 : 0;
        const pShares = cap.shares ? at : 0; at += cap.shares ? nk * 8 : 0;
        const pOwner = cap.owner ? at : 0; at += cap.owner ? n * 4 : 0;
        const pPiece = cap.piece ? at : 0;
        const f64 = new Float64Array(c.x.memory.buffer, base, n * 3);
        f64.set(X, 0); f64.set(Y, n); f64.set(Z, 2 * n);
        rc = c.x.ip_eval_contact(this.id, progIndex, base, base + n * 8, base + n * 16, n, base + n * 24, K, pOwner, pPiece, pCuts, pShares);
        if (rc !== 0) return null;
        if (cap.owner) cap.owner.fill(-1);
        if (cap.piece) cap.piece.fill(-1);
        if (cap.cuts) cap.cuts.fill(Infinity);
        if (cap.shares) cap.shares.fill(Infinity);
        const mem = c.x.memory.buffer;
        if (cap.cuts) cap.cuts.set(new Float64Array(mem, pCuts, nk));
        if (cap.shares) cap.shares.set(new Float64Array(mem, pShares, nk));
        if (cap.owner) cap.owner.set(new Int32Array(mem, pOwner, n));
        if (cap.piece) cap.piece.set(new Int32Array(mem, pPiece, n));
        return c.copyOut(Float64Array, base + n * 24, n);
      } finally {
        c.x.free(base);
      }
    });
    if (rc !== 0) throw refusal(`implicit: the core refused program ${progIndex} (malformed, a texture or mesh slot it lacks, or a child index past cap.K)`);
    return out;
  }

  /**
   * evaluateLeaves(plan) on the core: { vals: a Float32Array per leaf, clipped }. The
   * plan's textures and programs must already be in the session, added in plan order
   * (a leaf's progIndex is the session's program index). The samples stay in the
   * session for mesh(); with `readBack: false` they are not copied out (`vals` is null).
   * An owner plan (`ownerRoot ≥ 0`) also captures each sample's owner, as evaluateLeaves
   * does: read them with leafOwners().
   */
  sample(plan, { readBack = true, cache = null } = {}) {
    const { c } = this;
    const { origin, edge, n, leaves } = plan ?? {};
    const base = plan?.base ?? null;
    if (!isNumbers(origin) || origin.length !== 3 || !origin.every(Number.isFinite) || !(edge > 0) || !Number.isFinite(edge)
      || !isNumbers(n) || n.length !== 3 || !n.every((v) => isInt32(v) && v >= 2) || !Array.isArray(leaves)
      || (base !== null && (!isNumbers(base) || base.length !== 3 || !base.every((b, a) => isInt32(b) && isInt32(b + n[a] + LEAF))))) {   // base + i0 + i stays an int32
      throw refusal("implicit: sample takes a plan with origin, edge, n and leaves (and an integer base, if anchored)");
    }
    const ownerK = plan.ownerRoot >= 0 ? plan.ownerK : 0;
    if (!Number.isInteger(ownerK) || ownerK < 0 || ownerK > MAX_OWNER_K) throw refusal(`implicit: a plan's ownerK must be an integer 0..${MAX_OWNER_K}`);
    const count = leaves.length;
    const L = new Int32Array(count * 4);
    for (let k = 0; k < count; k++) {
      const { i0, j0, l0, progIndex } = leaves[k];
      // planLeaves only emits leaves whose first cell is a grid cell (i0 < n[0] − 1, …);
      // the mesher's weld keys rely on it. (A leaf may run past the grid's end — i0 + LEAF ≥ n
      // is normal near the far faces — the mesher clamps its cells there.)
      if (!isInt32(i0) || !isInt32(j0) || !isInt32(l0) || !isInt32(progIndex) || i0 < 0 || j0 < 0 || l0 < 0
        || i0 >= n[0] - 1 || j0 >= n[1] - 1 || l0 >= n[2] - 1) {
        throw refusal("implicit: a plan leaf needs integer i0, j0, l0 inside the grid's cells and a program index");
      }
      L[4 * k] = i0; L[4 * k + 1] = j0; L[4 * k + 2] = l0; L[4 * k + 3] = progIndex;
    }
    // The cache, as evaluateLeaves takes it: a keyed leaf the cache holds is skipped and
    // preloaded with the entry's samples (and owners); every other keyed leaf is put after
    // the sample, from one read-back of the store.
    const owned = ownerK > 0;
    const keys = cache ? leafKeys(plan) : null;
    let skip = null, preVals = null, preOwners = null, cacheHits = 0;
    if (keys) {
      for (let k = 0; k < count; k++) {
        if (keys[k] === null) continue;
        const e = cache.get(keys[k]);
        if (e === undefined || e.vals?.length !== LEAF_SAMPLES || (owned && e.owner?.length !== LEAF_SAMPLES)) continue;
        if (!skip) {
          skip = new Uint8Array(count);
          preVals = new Float32Array(count * LEAF_SAMPLES);
          if (owned) preOwners = new Int8Array(count * LEAF_SAMPLES);
        }
        skip[k] = 1;
        preVals.set(e.vals, k * LEAF_SAMPLES);
        if (owned) preOwners.set(e.owner, k * LEAF_SAMPLES);
        cacheHits++;
      }
    }
    const puts = keys ? keys.some((key, k) => key !== null && !(skip && skip[k])) : false;
    let preloadFields;
    if (puts && plan.fieldLayout && cache.fields && base && !owned) {
      skip ??= new Uint8Array(count);
      preloadFields = this.#call(() => cache.fields.preload(this, plan, keys, skip));
      if (!preloadFields && !preVals) skip = null;
    }
    let rc = 0;
    const out = this.#call(() => {
      let pl = 0, po = 0, pn = 0, pb = 0, ps = 0, pv = 0, pw = 0;
      try {
        pl = c.copyIn(L);
        po = c.copyIn(Float64Array.from(origin));
        pn = c.copyIn(Int32Array.from(n));
        if (base !== null) pb = c.copyIn(Int32Array.from(base));
        if (skip) {
          ps = c.copyIn(skip);
          // With no whole-leaf hits, native blending writes this buffer directly.
          pv = preVals ? c.copyIn(preVals) : c.alloc(count * LEAF_SAMPLES * 4);
          if (preOwners) pw = c.copyIn(preOwners);
        }
        preloadFields?.(pl, pb, ps, pv);
        rc = c.x.ip_sample_cached(this.id, pl, count, po, edge, pn, ownerK, pb, ps, pv, pw);
      } finally {
        for (const p of [pl, po, pn, pb, ps, pv, pw]) if (p) c.x.free(p);
      }
      if (rc !== 0) return null;
      const clipped = c.x.ip_clipped(this.id) === 1;
      const all = readBack || puts ? c.copyOut(Float32Array, c.x.ip_leaf_vals(this.id), count * LEAF_SAMPLES) : null;
      const allOwners = puts && owned ? c.copyOut(Int8Array, c.x.ip_leaf_owners(this.id), count * LEAF_SAMPLES) : null;
      return { all, allOwners, clipped };
    });
    if (rc !== 0) throw refusal("implicit: the core refused the plan (a program index the session lacks, a program it will not run, or a child index past ownerK)");
    this.#leafCount = count;
    if (puts) {
      // Copies, not views: an entry must not pin the whole store's buffer.
      for (let k = 0; k < count; k++) {
        if (keys[k] === null || (skip && skip[k])) continue;
        const at = k * LEAF_SAMPLES;
        cache.put(keys[k], { vals: out.all.slice(at, at + LEAF_SAMPLES), owner: owned ? out.allOwners.slice(at, at + LEAF_SAMPLES) : null });
      }
    }
    if (!readBack) return { vals: null, clipped: out.clipped, cacheHits };
    const vals = new Array(count);
    for (let k = 0; k < count; k++) vals[k] = out.all.subarray(k * LEAF_SAMPLES, (k + 1) * LEAF_SAMPLES);
    return { vals, clipped: out.clipped, cacheHits };
  }

  /**
   * The last sample()'s owners — sparse.js's leaf `owner`: an Int8Array per leaf, in plan
   * order (the owning child, or −1 where the stored value is ≥ 0) — or null when that plan had
   * no owner root (or nothing has been sampled).
   */
  leafOwners() {
    const { c } = this;
    return this.#call(() => {
      const ptr = c.x.ip_leaf_owners(this.id);
      if (!ptr) return null;
      const count = this.#leafCount, all = c.copyOut(Int8Array, ptr, count * LEAF_SAMPLES), out = new Array(count);
      for (let k = 0; k < count; k++) out[k] = all.subarray(k * LEAF_SAMPLES, (k + 1) * LEAF_SAMPLES);
      return out;
    });
  }

  /**
   * meshStore on the core, over the samples of the last sample(): { positions:
   * Float64Array, indices: Uint32Array, vertLeaf: Int32Array }, or null with
   * `readBack: false`. The mesh stays in the session for the later stages.
   */
  mesh({ readBack = true } = {}) {
    const { c } = this;
    let rc = 0;
    const out = this.#call(() => {
      rc = c.x.ip_mesh(this.id);
      return rc === 0 && readBack ? this.#readMesh() : null;
    });
    if (rc !== 0) throw refusal("implicit: the core refused to mesh (nothing sampled yet)");
    return out;
  }

  // The session mesh as { positions, indices, vertLeaf } copies (inside #call), plus an owner
  // mesh's vertOwner, ownerHeld, pinned and (once cut) crease.
  #readMesh() {
    const { c } = this;
    const nv = c.x.ip_vertex_count(this.id), ni = c.x.ip_index_count(this.id);
    const mesh = {
      positions: c.copyOut(Float64Array, c.x.ip_positions(this.id), nv * 3),
      indices: c.copyOut(Uint32Array, c.x.ip_indices(this.id), ni),
      vertLeaf: c.copyOut(Int32Array, c.x.ip_vert_leaf(this.id), nv),
    };
    const owner = c.x.ip_vert_owner(this.id);
    if (owner) {
      mesh.vertOwner = c.copyOut(Int32Array, owner, nv);
      mesh.ownerHeld = c.copyOut(Uint8Array, c.x.ip_owner_held(this.id), nv);
      mesh.pinned = c.copyOut(Uint8Array, c.x.ip_pinned(this.id), nv);
      const crease = c.x.ip_crease_marks(this.id);
      if (crease) mesh.crease = c.copyOut(Uint8Array, crease, nv);
    }
    return mesh;
  }

  /**
   * The root contact the owner stages read: `node` is its IR node ({ attWorld, gap }) — the
   * attachment table with its anchors in world space (the owner stages test world mesh positions;
   * `att`, the node-frame table, is the field's), and the gap that sets its clearance
   * (contact.js's clearance) —
   * handed in with contact.js's CREASE_SNAP, CREASE_TOL and DETAIL_SEAM_FADE.
   */
  setContact(node) {
    const { c } = this;
    const att = node?.attWorld ?? new Float64Array(0), gap = node?.gap ?? 0;
    if (!isNumbers(att) || att.length % 8 || typeof gap !== "number") throw refusal("implicit: setContact takes a contact node's attWorld (8 doubles per attachment) and gap");
    let rc = 0;
    this.#call(() => {
      const pa = att.length ? c.copyIn(Float64Array.from(att)) : c.alloc(8);
      try {
        rc = c.x.ip_set_contact(this.id, pa, att.length, clearance(gap), gap, CREASE_SNAP, CREASE_TOL, DETAIL_SEAM_FADE);
      } finally {
        c.x.free(pa);
      }
    });
    if (rc !== 0) throw refusal("implicit: the core refused the contact");
  }

  // An owner stage (`fn` the export) on the session mesh: its mesh and owner fields, or null with `readBack: false`.
  #ownerStage(fn, what, readBack) {
    const { c } = this;
    let rc = 0;
    const out = this.#call(() => {
      rc = c.x[fn](this.id);
      if (rc !== 0 || !readBack) return null;
      const m = this.#readMesh();
      const nr = c.x.ip_normals(this.id);
      return nr ? { ...m, normals: c.copyOut(Float64Array, nr, m.vertLeaf.length * 3) } : m;
    });
    if (rc !== 0) throw refusal(`implicit: the core refused ${what}`);
    return out;
  }

  /**
   * meshStoreOwners on the core, over the last sample() (an owner plan) with the contact set
   * (setContact): { positions, indices, vertLeaf, vertOwner, ownerHeld, pinned }, or null with
   * `readBack: false`. Later stages (cleanup, crease, untangle, detail) carry the owner fields.
   */
  meshOwners({ readBack = true } = {}) {
    return this.#ownerStage("ip_mesh_owners", "to mesh owners (no owner plan sampled, no contact set, or a sample without a piece)", readBack);
  }

  /** cutCreases on the session's cleaned owner mesh: the mesh with its owner fields and `crease`. */
  crease({ readBack = true } = {}) {
    return this.#ownerStage("ip_crease", "the crease cut (no cleaned owner mesh, or no contact set)", readBack);
  }

  /**
   * sharpenMesh (sharpen.js) on the session's cleaned mesh (an owner mesh after the crease cut):
   * the mesh with its normals (and owner fields), or null with `readBack: false`. The stage's
   * tables stay in the session (sharpCounts reads them); only untangle carries them on.
   */
  sharpen({ readBack = true } = {}) {
    const { c } = this;
    let rc = 0;
    const out = this.#call(() => {
      rc = c.x.ip_sharpen(this.id);
      if (rc !== 0 || !readBack) return null;
      const m = this.#readMesh();
      // As cleanup reads them: an empty mesh's normals are an empty array, never absent.
      return { ...m, normals: this.#normalsOut(m.vertLeaf.length) };
    });
    if (rc !== 0) throw refusal("implicit: the core refused to sharpen (no cleaned mesh with normals, or a field read it cannot run)");
    return out;
  }

  /** sharpCounts (result.js) of the session mesh: { edges, corners }, before any detail. */
  sharpCounts() {
    const { c } = this;
    return this.#call(() => ({ edges: c.x.ip_sharp_count(this.id, 1), corners: c.x.ip_sharp_count(this.id, 2) }));
  }

  /** sharpMarks (result.js) of the session mesh of `nv` vertices: a Uint8Array, before any detail. */
  sharpMarks(nv) {
    const { c } = this;
    return this.#call(() => {
      const out = new Uint8Array(nv), ptr = c.x.ip_sharp_marks(this.id, nv);
      if (ptr) out.set(c.copyOut(Uint8Array, ptr, nv));
      return out;
    });
  }

  /** untangle on the session's cut owner mesh: the mesh with its owner fields and `crease`. */
  untangle({ readBack = true } = {}) {
    return this.#ownerStage("ip_untangle", "to untangle (no cut owner mesh)", readBack);
  }

  /** triangleOwners of the session's owner mesh: an Int32Array, one owner per triangle. */
  triOwners() {
    const { c } = this;
    const out = this.#call(() => {
      const ptr = c.x.ip_tri_owners(this.id);
      return ptr ? c.copyOut(Int32Array, ptr, c.x.ip_index_count(this.id) / 3) : null;
    });
    if (!out) throw refusal("implicit: the core refused triangle owners (no owner mesh)");
    return out;
  }

  /**
   * Replaces the session mesh with `{ positions, indices, vertLeaf }` (after a
   * sample(); each vertLeaf names a leaf of that store), and its `normals` (xyz per
   * vertex) when given — so the later stages can run on a mesh the mesher did not make.
   */
  loadMesh({ positions, indices, vertLeaf, normals = null } = {}) {
    const { c } = this;
    if (!isNumbers(positions) || !isNumbers(indices) || !isNumbers(vertLeaf) || positions.length !== vertLeaf.length * 3 || indices.length % 3
      || (normals !== null && (!isNumbers(normals) || normals.length !== positions.length))) {
      throw refusal("implicit: loadMesh takes positions (xyz), indices (triangles), a vertLeaf per vertex and optional normals (xyz)");
    }
    let rc = 0;
    this.#call(() => {
      let pp = 0, pi = 0, pl = 0, pn = 0;
      try {
        pp = c.copyIn(Float64Array.from(positions));
        pi = c.copyIn(Uint32Array.from(indices));
        pl = c.copyIn(Int32Array.from(vertLeaf));
        // An empty mesh's normals still pass a real pointer (null means "none").
        if (normals) pn = normals.length ? c.copyIn(Float64Array.from(normals)) : c.alloc(8);
        rc = c.x.ip_mesh_load(this.id, pp, vertLeaf.length, pi, indices.length, pl, pn);
      } finally {
        if (pp) c.x.free(pp);
        if (pi) c.x.free(pi);
        if (pl) c.x.free(pl);
        if (pn) c.x.free(pn);
      }
    });
    if (rc !== 0) throw refusal("implicit: the core refused the mesh (nothing sampled, or an index or leaf out of range)");
  }

  /**
   * projectVertices on the session mesh, in place: `which` (default every vertex)
   * moved by one clamped Newton step; with `normals: true` the session's normals
   * (zeros where none was found) are written too. Returns { positions, normals }
   * (normals null when not asked for).
   */
  project({ maxStep, which = null, normals = false } = {}) {
    const { c } = this;
    if (!(typeof maxStep === "number") || Number.isNaN(maxStep) || (which !== null && !isNumbers(which))) {
      throw refusal("implicit: project takes a maxStep and an optional which (vertex indices)");
    }
    let rc = 0;
    const out = this.#call(() => {
      let pw = 0;
      try {
        // A null pointer means every vertex, so an empty `which` still passes a real one.
        if (which) pw = which.length ? c.copyIn(Int32Array.from(which)) : c.alloc(4);
        rc = c.x.ip_project(this.id, pw, which ? which.length : 0, maxStep, normals ? 1 : 0);
      } finally {
        if (pw) c.x.free(pw);
      }
      if (rc !== 0) return null;
      const nv = c.x.ip_vertex_count(this.id);
      return {
        positions: c.copyOut(Float64Array, c.x.ip_positions(this.id), nv * 3),
        normals: normals ? this.#normalsOut(nv) : null,
      };
    });
    if (rc !== 0) throw refusal("implicit: the core refused to project (no mesh, or a vertex index out of range or repeated)");
    return out;
  }

  #normalsOut(nv) {
    const { c } = this;
    const ptr = c.x.ip_normals(this.id);
    return ptr ? c.copyOut(Float64Array, ptr, nv * 3) : new Float64Array(nv * 3);
  }

  /**
   * cleanupMesh on the session mesh, in place: { positions, indices, vertLeaf,
   * normals }, or null with `readBack: false` (the result stays in the session).
   */
  cleanup(opts = CLEANUP, { readBack = true } = {}) {
    const { c } = this;
    const { collapseFrac, relaxPasses, relaxWeight, maxMoveCells, decimateFrac = 0, decimatePasses = 0, decimateMinAngle = 0, decimateMaxTurn = 0, decimateMaxSpread = 0,
      decimateMinAccept = 0, decimateMinGain = 0 } = opts ?? {};
    if (![collapseFrac, relaxWeight, maxMoveCells, decimateFrac, decimateMinAngle, decimateMaxTurn, decimateMaxSpread, decimateMinAccept, decimateMinGain].every((v) => typeof v === "number") || !isInt32(relaxPasses) || !isInt32(decimatePasses)) {
      throw refusal("implicit: cleanup takes collapseFrac, relaxPasses (an integer), relaxWeight, maxMoveCells and optional decimateFrac, decimatePasses (an integer), decimateMinAngle, decimateMaxTurn, decimateMaxSpread, decimateMinAccept, decimateMinGain");
    }
    // cleanupMesh decimates only when decimateFrac > 0 (NaN included: no); the
    // guards' cos² are computed here, in JS, so both sides compare against the same doubles.
    const passes = decimateFrac > 0 ? decimatePasses : 0;
    let rc = 0;
    const out = this.#call(() => {
      rc = c.x.ip_cleanup(this.id, collapseFrac, relaxPasses, relaxWeight, maxMoveCells, decimateFrac, passes, guardCos2(decimateMinAngle), guardCos2(decimateMaxTurn), guardCos2(decimateMaxSpread),
        decimateMinAccept, decimateMinGain);
      if (rc !== 0 || !readBack) return null;
      const m = this.#readMesh();
      return { ...m, normals: this.#normalsOut(m.vertLeaf.length) };
    });
    if (rc !== 0) throw refusal("implicit: the core refused to clean up (nothing meshed yet)");
    return out;
  }

  /**
   * applySurfaceDetail on the session mesh, in place, after cleanup(): `flat` is
   * flattenDetail(compiled) ({ entries: 28 doubles per entry, programs: the expr
   * heights }), whose programs are added to the session first (once per flat). Returns { positions,
   * indices, vertLeaf, normals }, or null with `readBack: false`.
   */
  detail(flat, { readBack = true } = {}) {
    const { c } = this;
    const { entries, programs } = flat ?? {};
    if (!(entries instanceof Float64Array) || entries.length % DETAIL_STRIDE || !Array.isArray(programs)) {
      throw refusal(`implicit: detail takes flattenDetail's { entries (${DETAIL_STRIDE} doubles per entry), programs }`);
    }
    // A flat's programs join the session once, however often it is applied.
    let index = this.#detailIndex.get(programs);
    if (!index) {
      index = Int32Array.from(programs, (p) => this.addProgram(p));
      this.#detailIndex.set(programs, index);
    }
    let rc = 0;
    const out = this.#call(() => {
      let pe = 0, pp = 0;
      try {
        pe = c.copyIn(entries);
        pp = c.copyIn(index);
        rc = c.x.ip_detail(this.id, pe, entries.length / DETAIL_STRIDE, pp, index.length);
      } finally {
        if (pe) c.x.free(pe);
        if (pp) c.x.free(pp);
      }
      if (rc !== 0 || !readBack) return null;
      const m = this.#readMesh();
      return { ...m, normals: this.#normalsOut(m.vertLeaf.length) };
    });
    if (rc !== 0) throw refusal("implicit: the core refused the detail (no cleaned-up mesh, a texture slot or expr program it cannot run, or a failed projection)");
    return out;
  }

  /** The session's normals (double ×3 per vertex; zeros if none were written). */
  normals() {
    const { c } = this;
    return this.#call(() => this.#normalsOut(c.x.ip_vertex_count(this.id)));
  }

  /** Frees the session. Safe to call twice, and on a poisoned instance (nothing is touched then). */
  destroy() {
    const { c } = this;
    if (!this.id) return;
    const id = this.id, io = this.io;
    this.id = 0;
    this.io = 0;
    this.cap = 0;
    c.live--;
    if (!c.poisoned) {
      try {
        if (io) c.x.free(io);
        c.x.ip_session_destroy(id);
      } catch (err) {
        poisonCore(c, err);
      }
    }
    releaseIfIdle(c);
  }
}

// Can the core take this plan? The session copies each texture and program in as
// typed bytes, so anything else (and a plan the core cannot index) runs the JS.
function acceptsPlan(plan) {
  const { textures, programs, leaves } = plan;
  if (!Array.isArray(textures) || !Array.isArray(programs) || !Array.isArray(leaves)) return false;
  for (const t of textures) {
    if (!(t?.data instanceof Float32Array) || !(t.width >= 1) || !(t.height >= 1) || !Number.isInteger(t.width) || !Number.isInteger(t.height)
      || t.data.length !== t.width * t.height) return false;
  }
  return programs.every((p) => p instanceof Float64Array);
}

/**
 * meshImplicit(compiled, edge) on the core, from planLeaves' `plan`: the same
 * object, bit for bit — sample, mesh, cleanup (`opts`, CLEANUP or the preview
 * tier's PREVIEW_CLEANUP) and, when the part has
 * any, the surface detail, all on one session, with the warnings worded by
 * implicitResult as the JS's are. A contact root (`compiled.ownerRoot ≥ 0`, with
 * `owners`, the default) takes the owner path as meshImplicit does — owner mesher, owner
 * cleanup, crease cut, sharpen, untangle and the detail's seam fade — and its result gains
 * `vertOwner`, `ownerHeld`, `pinned`, `crease` and `triOwner`. Returns null when the JS must
 * answer instead: the core is off or unavailable, its full build is not loaded yet (core.js
 * fullCore, which asks for it), it refused the plan (counted, not reported),
 * or it faulted (the instance is poisoned and the fallback reported).
 *
 * `cache` (a createSampleCache(), with an anchored plan) is taken as evaluateLeaves takes it,
 * on the session (NativeSession.sample): `result.stats.cacheHits` counts the leaves it served.
 */
export function meshImplicitCore(compiled, edge, plan, opts = CLEANUP, { owners = true, cache = null } = {}) {
  const fields = plan.fieldLayout ? cache?.fields : null;
  const c = fullCore(fields);
  if (!c) return null;
  if (!acceptsPlan(plan)) { fields?.clear(); countRefusedMesh(); return null; }
  const flat = compiled.detail.length ? flattenDetail(compiled) : null;
  const ownerPath = owners && compiled.ownerRoot >= 0;
  let s = null, mesh, clipped, cacheHits = 0, triOwner = null, sharp = null, marks = null;
  try {
    s = new NativeSession(c);
    // Plan order: a leaf's progIndex and a program's texture and mesh slots are session
    // indices (plan.textures IS compiled.textures, so the detail's slots name the same ones,
    // and plan.textures.meshes IS compiled.meshes, in first-use order).
    s.addTables(plan.textures);
    // Room for every program at once: the module's allocator grows its memory a little at a time,
    // and each growth detaches every view of it. A program is held twice, as its code and as its
    // decoded ops (32 bytes each, in a vector that doubles), so its bytes are counted 2.2 times.
    s.reserve(plan.programs.reduce((sum, p) => sum + p.byteLength, 0) * 2.2);
    plan.programs.forEach((p, i) => { if (s.addProgram(p) !== i) throw refusal("implicit: the core numbered a program out of plan order"); });
    if (ownerPath) s.setContact(compiled.ir.nodes[compiled.ownerRoot]);
    ({ clipped, cacheHits } = s.sample(plan, { readBack: false, cache }));
    if (ownerPath) {
      s.meshOwners({ readBack: false });
      s.cleanup(opts, { readBack: false });
      s.crease({ readBack: false });
      s.sharpen({ readBack: false });
      mesh = s.untangle({ readBack: !flat });
      sharp = s.sharpCounts();
      if (flat) mesh = s.detail(flat);
      else marks = s.sharpMarks(mesh.positions.length / 3);
      triOwner = s.triOwners();
    } else {
      s.mesh({ readBack: false });
      s.cleanup(opts, { readBack: false });
      mesh = s.sharpen({ readBack: !flat });
      sharp = s.sharpCounts();
      if (flat) mesh = s.detail(flat);
      else marks = s.sharpMarks(mesh.positions.length / 3);
    }
  } catch (err) {
    if (err === CORE_FAULT) return null;   // poisoned and reported already
    if (err?.code === CORE_REFUSED) { countRefusedMesh(); return null; }
    poisonCore(c, err);   // anything else thrown from inside the module is a fault too
    return null;
  } finally {
    s?.destroy();
    fields?.finish();
  }
  // Outside the try: pure JS, so a throw here can never poison the core.
  const result = implicitResult(compiled, edge, plan, mesh, clipped, sharp);
  result.stats.cacheHits = cacheHits;
  if (marks) result.sharp = marks;
  if (ownerPath) Object.assign(result, { vertOwner: mesh.vertOwner, ownerHeld: mesh.ownerHeld, pinned: mesh.pinned, crease: mesh.crease, triOwner });
  return result;
}
