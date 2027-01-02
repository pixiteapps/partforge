// Preview-only world-space expression grids. Match exact programs (including
// uniforms) and lattice coordinates. Only the private WASM instance owns data.
import { emitExprProgram, callProgram } from "./program.js";
import { LEAF, interior } from "./sparse.js";

const MiB = 2 ** 20;
const equal = (a, b) => a.length === b.length && a.every((x, i) => Object.is(x, b[i]));

// The browser exposes only coarse hints. WorkerNavigator may omit both
// deviceMemory and userAgentData, especially on iOS and iPadOS.
export function fieldBudget(nav = globalThis.navigator) {
  const ram = nav?.deviceMemory;
  const mobile = nav?.userAgentData?.mobile || /Android|iPhone|iPad|iPod|Mobile/i.test(nav?.userAgent ?? "")
    || (nav?.platform === "MacIntel" && nav?.maxTouchPoints > 1);
  if (ram <= 2) return 0;
  if (mobile) return (ram >= 8 ? 64 : 32) * MiB;
  return (ram <= 4 ? 64 : 128) * MiB;
}

export function createFieldCache({ maxBytes = fieldBudget(), idleMs = 30_000, select } = {}) {
  let core, lattice, timer, grids = [], evaluated = 0, reused = 0;
  function clear() {
    clearTimeout(timer);
    timer = core = lattice = undefined;
    grids = [];
  }
  function finish() {
    // Measure inactivity from completion, including on whole-leaf hits.
    clearTimeout(timer);
    if (!core || core.poisoned || !grids.length || core.x.memory.buffer.byteLength > maxBytes + 96 * MiB) {
      clear();
      return;
    }
    timer = setTimeout(clear, idleMs);
    timer.unref?.();
  }
  const allocate = size => core.alloc(size * 8);
  // A WASM allocation may detach every existing view. Keep only offsets.
  const view = f => new Float64Array(core.x.memory.buffer, f.data, f.size);
  const free = f => core.x.free(f.data);

  // Reject oversized plans before booting a private instance. Drop the old
  // instance too, so ordinary previews can use the shared core's recycling.
  function prepare(plan) {
    const { base, edge, n, leaves, blends } = plan;
    if (!maxBytes || !blends || !base || !blends.some(Boolean)) return clear();
    // Anchored grids may grow by a few cells as siblings move. Keep
    // strides stable across small changes to the far faces.
    const stride = v => Math.ceil(v / 8) * 8;
    const nx = stride(n[0]), plane = nx * stride(n[1]);
    const shape = [edge, ...base, nx, plane];
    if (plane * n[2] > 0x7fffffff) return clear();
    const fields = new Map();
    for (const blend of blends) {
      if (!blend) continue;
      for (const input of blend.inputs) {
        if (!fields.has(input.expr)) fields.set(input.expr, { lo: n[2], hi: 0 });
      }
    }
    if (select) {
      let maxOps = 0;
      for (const expr of fields.keys()) maxOps = Math.max(maxOps, expr.ops.length);
      if (!select({ fieldCount: fields.size, maxOps })) return clear();
    }
    // Limit each allocation to its active Z interval. A shallow puddle
    // shouldn't cost a full-height grid. Include whole hits for stable bounds.
    for (let k = 0; k < leaves.length; k++) {
      const { progIndex, l0 } = leaves[k];
      if (!interior(leaves[k], n) || !blends[progIndex]) continue;
      for (const input of blends[progIndex].inputs) {
        const f = fields.get(input.expr);
        f.lo = Math.min(f.lo, l0);
        f.hi = Math.max(f.hi, l0 + LEAF + 1);
      }
    }
    let bytes = 0;
    for (const f of fields.values()) {
      f.offset = f.lo * plane;
      f.size = plane * Math.max(0, f.hi - f.lo);
      bytes += f.size * 8;
    }
    if (!bytes || bytes > maxBytes) return clear();
    for (const [expr, field] of fields) {
      field.program = emitExprProgram(expr);   // the grid's identity
      const slot = plan.textures.formulas?.slotOf.get(expr);
      field.run = slot === undefined ? field.program : callProgram(slot);
    }
    if (lattice && !equal(lattice, shape)) clear();
    lattice = shape;
    plan.fieldLayout = { fields, nx, plane };
  }

  function preload(session, plan, keys, skip) {
    if (core !== session.c) return;
    const { leaves, blends, edge } = plan;
    const { fields, nx, plane } = plan.fieldLayout;
    // Match all unchanged programs before recycling buffers from edited fields.
    for (const f of fields.values()) {
      const index = grids.findIndex(g => equal(g.program, f.program));
      if (index < 0) continue;
      const old = grids.splice(index, 1)[0];
      if (old.offset === f.offset && old.size === f.size) f.data = old.data;
      else {
        // Preserve the intersection when pruning changes the active levels.
        const lo = Math.max(f.lo, old.lo), hi = Math.min(f.hi, old.hi);
        f.data = allocate(f.size);
        view(f).fill(NaN);
        if (hi > lo) view(f).set(view(old).subarray((lo - old.lo) * plane, (hi - old.lo) * plane), (lo - f.lo) * plane);
        free(old);
      }
    }
    for (const f of fields.values()) {
      if (!f.data) {
        const index = grids.findIndex(g => g.size === f.size);
        f.data = index < 0 ? allocate(f.size) : grids.splice(index, 1)[0].data;
        view(f).fill(NaN);
      }
      f.id = session.addProgram(f.run);
    }
    grids.forEach(free);
    grids = [...fields.values()];
    const meta = [grids.length];
    for (const f of grids) meta.push(f.data, f.offset, f.size, f.id);
    meta.push(blends.length);
    for (const b of blends) {
      if (!b) { meta.push(-1, 0); continue; }
      meta.push(session.addProgram(b.code), b.inputs.length);
      for (const input of b.inputs) meta.push(grids.indexOf(fields.get(input.expr)), input.dst);
    }

    return (pl, pb, ps, pv) => {
      const ptr = core.copyIn(Int32Array.from(meta));
      try {
        // Only change the native mask. Leave the JS whole-hit mask intact.
        const before = new Uint8Array(core.x.memory.buffer, ps, leaves.length);
        for (let k = 0; k < keys.length; k++) if (keys[k] === null) before[k] = 3;
        const rc = core.x.ip_field_preload(session.id, pl, leaves.length, pb, edge, nx, plane, ptr, ps, pv, core.scratch);
        const mask = new Uint8Array(core.x.memory.buffer, ps, leaves.length);
        for (let k = 0; k < mask.length; k++) if (mask[k] === 3) mask[k] = 0;
        if (rc) {
          mask.set(skip);
          grids.forEach(free);
          grids = [];
          return;
        }
        const stats = new Int32Array(core.x.memory.buffer, core.scratch, 2);
        evaluated += stats[0];
        reused += stats[1];
      } finally { core.x.free(ptr); }
    };
  }
  return {
    enabled: maxBytes > 0,
    prepare, finish, clear,
    instance(boot) { return core ??= boot(); },
    preload(...args) {
      try { return preload(...args); }
      catch (error) { clear(); throw error; }
    },
    resetStats() { evaluated = reused = 0; },
    stats: () => ({
      evaluated, reused, budgetMiB: maxBytes / MiB,
      wasmMiB: (core?.x.memory.buffer.byteLength ?? 0) / MiB,
      MiB: Math.round(grids.reduce((s, g) => s + g.size * 8, 0) / MiB),
    }),
  };
}
