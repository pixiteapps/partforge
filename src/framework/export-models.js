// The three plain model exports — STL, STEP and 3MF of the selected sub-parts — as
// functions, shared by jobs.js's export-stl / export-step / export-3mf jobs and the
// kit's 3D section (export/kit/model-section.js), so a model in a kit is byte for byte
// the file a plain download writes.
//
// Outside export/ on purpose: jobs.js imports this eagerly, and nothing under export/ may
// load at worker boot (test/worker-layering.test.js). Its imports are the ones jobs.js
// already held; the bed layout still loads lazily, on the first 3MF/STEP export.
//
// `ctx` is the job's own: { kernel, part, posed, label, exportName, onProgress, quality }.
import { meshTo3MF } from "./geometry/threemf.js";
import { printColor } from "./materials/resolve.js";
import { describeKernelThrow } from "./kernel-error.js";
import { SUBDIV_TOLERANCE } from "./geometry/subdiv/surface.js";

// The 3MF/STEP bed layout (export/bed-layout.js, which reads the DFM profile table).
const loadBedLayout = () => import("./export/bed-layout.js");

// The WASM traps that mean the kernel ran out of heap (or was corrupted by doing so).
const HEAP_TRAP_RE = /out of bounds memory access|memory access out of bounds|Cannot enlarge memory|out of memory/i;

// A piece of a many-piece export failed: say WHICH piece, how far the export got, and
// — when it is the heap that ran out — the one remedy the user can apply. The raw
// message stays LAST, after a colon, so a host's own trap classifier still matches it.
export function exportPieceError(thrown, { kernel, piece, index, count }) {
  const err = describeKernelThrow(thrown, { evidence: kernel._throwEvidence?.(thrown) });
  if (count < 2 || err?.code) return err; // one piece: the error already names it; coded errors are routed, not shown
  const raw = String(err?.message || err);
  const advice = HEAP_TRAP_RE.test(raw)
    ? " ran out of memory — export fewer parts at a time (each export needs room for the parts it builds)"
    : " failed";
  return new Error(`exporting "${piece}" (part ${index + 1} of ${count})${advice}: ${raw}`, { cause: thrown });
}

const sizeOfBox = (box) => [0, 1, 2].map((i) => box.max[i] - box.min[i]);

function sizeOfPositions(positions) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let j = 0; j < positions.length; j += 3) {
    for (let i = 0; i < 3; i++) {
      if (positions[j + i] < min[i]) min[i] = positions[j + i];
      if (positions[j + i] > max[i]) max[i] = positions[j + i];
    }
  }
  return positions.length ? sizeOfBox({ min, max }) : [0, 0, 0];
}

// One STL per part, in `names` order: [{ part, name, data, size? }] — `name` the part's
// export name, `size` its [x, y, z] extent when `sizes` is asked for.
export async function buildStlFiles(ctx, names, { sizes = false } = {}) {
  const { kernel, posed, label, exportName, onProgress, quality } = ctx;
  const out = [];
  for (const [i, name] of names.entries()) {
    onProgress(`building ${label(name)}`);
    try {
      const solid = posed(name, "export", onProgress);
      const size = sizes ? sizeOfBox(solid.boundingBox()) : undefined;
      out.push({ part: name, name: exportName(name), data: await solid.toSTL({ quality }), ...(sizes ? { size } : {}) });
    } catch (thrown) {
      throw exportPieceError(thrown, { kernel, piece: label(name), index: i, count: names.length });
    }
    // Each file is JS-owned once toSTL returns, so this piece's solids can go now.
    // Without it a many-piece export held every piece's print-quality build until
    // the job ended — the 105-plate forge of feedback #212 ran out of heap at
    // about the 100th plate.
    kernel.cleanup?.();
  }
  return out;
}

// An organic sub-part's mesh (ctx.meshes): its bounds for the bed layout, and a copy
// moved by the layout's offset.
function meshBounds(positions) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i += 3) for (let a = 0; a < 3; a++) {
    const v = positions[i + a];
    if (v < min[a]) min[a] = v;
    if (v > max[a]) max[a] = v;
  }
  return { min, max };
}
function shiftMesh({ positions, indices }, o) {
  const p = Float32Array.from(positions);
  for (let i = 0; i < p.length; i += 3) { p[i] += o[0]; p[i + 1] += o[1]; p[i + 2] += o[2]; }
  return { positions: p, indices };
}

// The signed volume of a closed mesh (positive when its triangles wind outward).
function meshVolume({ positions: P, indices: I }) {
  let v = 0;
  for (let t = 0; t < I.length; t += 3) {
    const a = 3 * I[t], b = 3 * I[t + 1], c = 3 * I[t + 2];
    v += P[a] * (P[b + 1] * P[c + 2] - P[b + 2] * P[c + 1])
      - P[a + 1] * (P[b] * P[c + 2] - P[b + 2] * P[c])
      + P[a + 2] * (P[b] * P[c + 1] - P[b + 1] * P[c]);
  }
  return v / 6;
}

// The surface area of a mesh.
function meshArea({ positions: P, indices: I }) {
  let area = 0;
  for (let t = 0; t < I.length; t += 3) {
    const a = 3 * I[t], b = 3 * I[t + 1], c = 3 * I[t + 2];
    const u = [P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]];
    const v = [P[c] - P[a], P[c + 1] - P[a + 1], P[c + 2] - P[a + 2]];
    area += Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) / 2;
  }
  return area;
}

// Every part in one STEP file. 3MF/STEP hold every selected piece in one file; printed
// views-map pieces export as built, so they are laid out apart (export/bed-layout.js).
// Sheet pieces keep their assembled pose. Returns { data, sizes?, notes } — sizes keyed
// by part.
//
// `ctx.meshes` (name → { positions, indices }) are organic sub-parts already built and
// meshed in their export pose by the Manifold worker (export-controller.js): they are
// not built here, they are laid out by their mesh's bounds, and each reaches toSTEP as a
// small stand-in solid carrying its mesh, which the writer turns into a tessellated
// solid. Without `meshes` this is the plain export.
//
// `ctx.exact` names the k.subdiv sub-parts (each also in `meshes`) to try as exact B-rep
// solids first, with the OCCT kernel's STEP switch on (docs/superpowers/specs/
// 2026-12-06-subdiv-step-brep-design.md). One that throws, is not a closed valid solid,
// is off its mesh's volume by more than the mesh's own error, or had a feature skipped by
// OCCT is written as its mesh instead, with a `tessellated` note; an exact surface short
// of the STEP tolerance is kept, with a `tolerance` note naming the sub-part. A heap
// trap is not a fallback: it stops the export, as a plain build's does.
// `notes`: [{ part, kind: "tessellated" | "tolerance", message }].
// A kernel without the switch (not OCCT) writes every exact name as its mesh, no note.
export async function buildStepFile(ctx, names, { sizes = false } = {}) {
  const { kernel, part, posed, label, exportName, onProgress } = ctx;
  const meshes = ctx.meshes ?? {};
  const exact = new Set(kernel._exactSubdiv ? (ctx.exact ?? []).filter((name) => meshes[name]) : []);
  const notes = [];
  const { layoutExportPieces, laidOutOnBed, exportLayoutOffsets } = await loadBedLayout();
  // A failed build names its sub-part, as STL and 3MF do — above all a k.implicit
  // call the probe did not see, which reaches OCCT and throws here.
  const buildPiece = (name, i) => {
    onProgress(`building ${label(name)}`);
    try { return posed(name, "export", onProgress); }
    catch (thrown) { throw exportPieceError(thrown, { kernel, piece: label(name), index: i, count: names.length }); }
  };
  // The exact attempt: the solid, or null when the piece falls back to its mesh (noted).
  // A heap trap is not a reason to fall back: the kernel's heap may be corrupt, so the
  // export stops with the piece named, as a plain build does.
  const heapTrap = (thrown, described) => thrown instanceof WebAssembly.RuntimeError
    || HEAP_TRAP_RE.test(String(thrown?.message)) || HEAP_TRAP_RE.test(String(described?.message));
  const reasonOf = (thrown, name, i) => {
    const described = describeKernelThrow(thrown, { evidence: kernel._throwEvidence?.(thrown) });
    if (heapTrap(thrown, described)) throw exportPieceError(thrown, { kernel, piece: label(name), index: i, count: names.length });
    if (thrown instanceof Error && thrown.message) return thrown.message.replace(/^subdiv: /, "");
    return described instanceof Error && described !== thrown && described.message ? described.message : "the exact build failed";
  };
  // What OCCT's repair path records when it leaves a feature out (occt-repair.js safeOp
  // and validChamfer, occt-roundall.js) or makes a chamfer smaller: the exact solid is then
  // not the shape the mesh is, so the piece falls back to its mesh.
  const SKIPPED_RE = /feature skipped|roundall-skipped|over-ran the geometry — reduced to/;
  const buildExact = (name, i) => {
    kernel.takeBuildWarnings?.();
    onProgress(`building ${label(name)}`);
    let reason = null, solid = null;
    kernel._exactSubdiv(true);
    try { solid = posed(name, "export", onProgress); }
    catch (thrown) { reason = reasonOf(thrown, name, i); }
    finally { kernel._exactSubdiv(false); }
    if (reason === null) {
      try {
        reason = kernel._solidProblem(solid);
        if (reason === null) {
          // The volume gate. The print mesh may lie up to SUBDIV_TOLERANCE.print inside the
          // surface, so its volume runs short by up to its area times that (1.7% on a 10 mm
          // box cage); the gate allows that or 0.5%, whichever is more. It catches a missing
          // or doubled piece of a boolean's compound, or a solid built from the wrong cage. It
          // does not catch a missing piece smaller than area x 0.05 mm^3, which on a small
          // body is a larger share of its volume than 0.5%.
          const target = meshVolume(meshes[name]);
          const diff = Math.abs(solid.volume() - target);
          if (diff > Math.max(0.005 * target, meshArea(meshes[name]) * SUBDIV_TOLERANCE.print)) {
            reason = `its volume is ${((diff / target) * 100).toFixed(1)}% off the mesh's`;
          }
        }
      } catch (thrown) { reason = reasonOf(thrown, name, i); }
    }
    const warnings = kernel.takeBuildWarnings?.() ?? [];
    if (reason === null) {
      const skipped = warnings.find((message) => SKIPPED_RE.test(message));
      if (skipped) reason = skipped.replace(/^subdiv: /, "");
    }
    if (reason !== null) {
      notes.push({ part: name, kind: "tessellated", message: `${label(name)} was written as a mesh: ${reason}` });
      return null;
    }
    // One note per distinct message: a sub-part that calls k.subdiv twice on cages that
    // miss alike gets one.
    const seen = new Set();
    for (const message of warnings) {
      if (!message.startsWith("subdiv: the exact surface") || seen.has(message)) continue;
      seen.add(message);
      notes.push({ part: name, kind: "tolerance", message: `${label(name)}: ${message.slice("subdiv: ".length)}` });
    }
    return solid;
  };
  const pieces = names.map((name, i) => {
    if (exact.has(name)) {
      const solid = buildExact(name, i);
      return solid ? { name, solid } : { name, mesh: meshes[name] };
    }
    if (meshes[name]) return { name, mesh: meshes[name] };
    return { name, solid: buildPiece(name, i) };
  });
  const extents = new Map();
  const colorOf = (name) => printColor(part.parts[name]?.display);
  let bodies;
  if (!pieces.some((pc) => pc.mesh)) {
    bodies = layoutExportPieces(part, pieces.map(({ name, solid }) => {
      if (sizes) extents.set(name, sizeOfBox(solid.boundingBox()));
      return { name, solid };
    })).map(({ name, solid }) => ({ name: exportName(name), solid, color: colorOf(name) }));
  } else {
    for (const pc of pieces) {
      pc.box = pc.mesh ? meshBounds(pc.mesh.positions) : (laidOutOnBed(part, pc.name) || sizes ? pc.solid.boundingBox() : null);
      if (sizes) extents.set(pc.name, sizeOfBox(pc.box));
    }
    const offsets = exportLayoutOffsets(part, pieces.filter((pc) => laidOutOnBed(part, pc.name)));
    bodies = pieces.map(({ name, solid, mesh }) => {
      const o = offsets.get(name);
      if (!mesh) return { name: exportName(name), solid: o ? solid.translate(o) : solid, color: colorOf(name) };
      return { name: exportName(name), solid: kernel.box({ size: [1, 1, 1] }), color: colorOf(name), mesh: o ? shiftMesh(mesh, o) : mesh };
    });
  }
  onProgress("writing STEP file");
  const data = await kernel.toSTEP(bodies);
  return { data, ...(sizes ? { sizes: extents } : {}), notes };
}

// The print a sub-part says it belongs to (`export.group`), as a slicer will list it.
const declaredGroup = (part, name) => {
  const group = part.parts[name]?.export?.group;
  return typeof group === "string" && group.trim() ? group.trim() : null;
};

// Every part in one 3MF file. One piece in the kernel at a time, as STL: build, read the
// bounds the bed layout needs, mesh into JS-owned arrays, free — then lay out from the
// bounds and shift the meshes (translation only, so this is the layout
// layoutExportPieces makes, but for one thing: differently coloured pieces that touch
// as built are one multi-colour print — print-groups.js — and are laid out and written
// as ONE object; so are the pieces that share a declared `export.group`, under that
// name). Returns { data, sizes? } — sizes keyed by part.
export async function build3mfFile(ctx, names, { sizes = false } = {}) {
  const { kernel, part, posed, label, exportName, onProgress, quality } = ctx;
  const { laidOutOnBed, exportLayoutOffsets, printGroups, groupName } = await loadBedLayout();
  const built = [];
  for (const [i, name] of names.entries()) {
    onProgress(`building ${label(name)}`);
    try {
      const solid = posed(name, "export", onProgress);
      const box = laidOutOnBed(part, name) ? solid.boundingBox() : null;
      const { positions, indices } = solid.toIndexedMesh({ quality });
      built.push({ name, box, positions, indices, color: printColor(part.parts[name]?.display), group: declaredGroup(part, name) });
    } catch (thrown) {
      throw exportPieceError(thrown, { kernel, piece: label(name), index: i, count: names.length });
    }
    kernel.cleanup?.();
  }
  const groups = printGroups(built);
  const offsets = exportLayoutOffsets(part, built.filter((b) => b.box), groups);
  // A group's name is what the slicer lists the object as; two groups never share one.
  const groupOf = new Map();
  const taken = new Set();
  for (const group of groups) {
    const base = declaredGroup(part, group[0]) ?? groupName(group.map(exportName));
    let title = base;
    for (let n = 2; taken.has(title); n++) title = `${base} ${n}`;
    taken.add(title);
    for (const name of group) groupOf.set(name, title);
  }
  const extents = new Map();
  const meshes = built.map(({ name, positions, indices, color }) => {
    if (sizes) extents.set(name, sizeOfPositions(positions));
    const o = offsets.get(name);
    if (o) for (let j = 0; j < positions.length; j += 3) { positions[j] += o[0]; positions[j + 1] += o[1]; positions[j + 2] += o[2]; }
    return { name: exportName(name), positions, indices, color, ...(groupOf.has(name) ? { group: groupOf.get(name) } : {}) };
  });
  onProgress("writing 3MF file");
  return { data: meshTo3MF(meshes), ...(sizes ? { sizes: extents } : {}) };
}
