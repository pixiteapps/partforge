// A k.subdiv cage as an exact OCCT solid (src/framework/geometry/occt-subdiv.js): one
// bicubic face per patch from subdivPatches, sewn into a closed, valid solid whose volume
// is the limit surface's. OCCT boots alone in this file (no Manifold).
import { afterAll, beforeAll, expect, test } from "vitest";
import { bootOcctKernel } from "../src/testing/occt.js";
import { subdivSolid, solidProblem } from "../src/framework/geometry/occt-subdiv.js";
import { createCage } from "../src/framework/geometry/subdiv/index.js";
import { subdivide } from "../src/framework/geometry/subdiv/surface.js";
import { subdivPatches } from "../src/framework/geometry/subdiv/patches.js";
import { cage } from "../src/framework/domains/organic/index.js";
import { cageHand } from "../src/parts/cage-hand.js";
import whale, { whaleCage } from "../src/parts/organic-whale.js";

let oc;
const owned = [];
beforeAll(async () => {
  await bootOcctKernel();
  oc = (await import("replicad")).getOC();
}, 120000);
afterAll(() => { for (const s of owned) s.delete(); });

const volumeOf = (s) => {
  const g = new oc.GProp_GProps_1();
  try { oc.BRepGProp.VolumeProperties_1(s, g, false, false, false); return g.Mass(); } finally { g.delete(); }
};
const faceCount = (s) => {
  const e = new oc.TopExp_Explorer_2(s, oc.TopAbs_ShapeEnum.TopAbs_FACE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE);
  let n = 0;
  try { for (; e.More(); e.Next()) n++; } finally { e.delete(); }
  return n;
};
// The signed volume of a subdivide() mesh.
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

// Builds the snapshot and checks what every cage must give.
function checkCage(snap, maxMs = Infinity) {
  const t0 = performance.now();
  const { shape, warning } = subdivSolid(oc, snap);
  const ms = performance.now() - t0;
  owned.push(shape);
  expect(solidProblem(oc, shape)).toBeNull();
  // subdivide's level-5 mesh has its points on the limit surface, so it lies inside a
  // convex surface and runs short of its volume: on the 20 mm box by 0.105%, while level 4
  // to 5 closes three quarters of the gap each level. Its Richardson extrapolation from levels 4
  // and 5 is the reference; the solid must also hold more than the inscribed mesh.
  const v4 = meshVolume(subdivide(snap, 4)), v5 = meshVolume(subdivide(snap, 5));
  const ref = v5 + (v5 - v4) / 3;
  const vol = volumeOf(shape);
  // Measured: within 0.0002% of it on every cage here, so the bar is ten times inside the
  // 0.1% asked.
  expect(Math.abs(vol - ref) / ref).toBeLessThan(0.0001);
  expect(vol).toBeGreaterThan(v5);
  const faces = faceCount(shape);
  expect(faces).toBe(subdivPatches(snap).patches.length);
  expect(warning).toBeNull();
  expect(ms).toBeLessThan(maxMs);
}

test("a box cage sews to a closed valid solid of its patches", () => {
  checkCage(createCage({ box: { size: [20, 20, 20] } }).snapshot());
});

test("a creased box cage sews to a closed valid solid like any other", () => {
  const c = createCage({ box: { size: [20, 20, 20], segs: [3, 3, 3] } });
  c.crease(c.snapshot().ids.filter((id) => id.startsWith("+z:")));
  const snap = c.snapshot();
  expect(subdivPatches(snap).creases).toBe(true);
  checkCage(snap);
});

test("the cage hand sews to a closed valid solid in under 10 s", () => {
  checkCage(cageHand(cage, null).snapshot(), 10000);
}, 60000);

test("the whale (a mirrored cage) sews to a closed valid solid", () => {
  checkCage(whaleCage({ cage }, whale.defaults).snapshot());
}, 60000);

test("a surface short of the STEP tolerance still builds, with a warning", () => {
  const snap = cageHand(cage, null).snapshot();
  const { shape, warning } = subdivSolid(oc, snap, { maxDepth: 0 });
  owned.push(shape);
  expect(solidProblem(oc, shape)).toBeNull();
  expect(warning).toMatch(/^subdiv: the exact surface is within [\d.]+ mm and [\d.]+° of smooth, not the 0\.05 mm and 1° a STEP file asks for — split the cage into more faces \(more segs, or more steps on an extrude\)$/);
  // D and A are the measured distance and angle at two significant figures.
  const { distance, tangentDeg } = subdivPatches(snap, { maxDepth: 0 });
  expect(warning).toContain(`within ${Number(distance.toPrecision(2))} mm and ${Number(tangentDeg.toPrecision(2))}°`);
}, 60000);

test("a surface cut short by the memory cap asks for fewer faces, and names the limits in effect", () => {
  // 1,944 faces stop at depth 4 (the memory cap); no depth meets a 0.0001° bar.
  const snap = createCage({ box: { size: [20, 20, 20], segs: [18, 18, 18] } }).snapshot();
  const { shape, warning } = subdivSolid(oc, snap, { tangentDeg: 1e-4, tolerance: 0.2 });
  owned.push(shape);
  expect(warning).toMatch(/^subdiv: the exact surface is within [\d.]+ mm and [\d.]+° of smooth, not the 0\.2 mm and 0\.0001° a STEP file asks for — use fewer, larger cage faces$/);
}, 60000);

test("solidProblem names what is wrong with a shape that is not a closed solid", () => {
  const box = new oc.BRepPrimAPI_MakeBox_2(10, 10, 10);
  const solid = box.Solid();
  expect(solidProblem(oc, solid)).toBeNull();
  // A single face: not a solid at all.
  const e = new oc.TopExp_Explorer_2(solid, oc.TopAbs_ShapeEnum.TopAbs_FACE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE);
  const face = e.Current();
  expect(typeof solidProblem(oc, face)).toBe("string");
  expect(solidProblem(oc, face)).toMatch(/^not /);
  // A solid on a shell with one face missing: valid to MakeSolid, but open.
  const sew = new oc.BRepBuilderAPI_Sewing(1e-6, true, true, true, false);
  e.Next();
  for (; e.More(); e.Next()) { const f = e.Current(); sew.Add(f); f.delete(); }
  const progress = new oc.Message_ProgressRange_1();
  sew.Perform(progress);
  const sewn = sew.SewedShape();
  const shell = oc.TopoDS.Shell_1(sewn);
  const maker = new oc.BRepBuilderAPI_MakeSolid_3(shell);
  const open = maker.Solid();
  expect(solidProblem(oc, open)).toBe("not closed");
  for (const o of [open, maker, shell, sewn, progress, sew, face, e, solid, box]) o.delete();
});
