// k.cage's mesh start: a cage from points and quad faces (the shape snapshot() returns),
// and what it is for, a cage whose points a build works out itself (a base plus weighted
// per-point offsets).
import { beforeAll, describe, expect, it, test } from "vitest";
import Module from "manifold-3d";
import { createManifoldKernel } from "../src/framework/geometry/manifold-backend.js";
import { createCage, isCage, MAX_CAGE_FACES } from "../src/framework/geometry/subdiv/index.js";
import { probeSubPartPose } from "../src/framework/pose-probe-core.js";

const clone = (v) => JSON.parse(JSON.stringify(v));
// A 2 × 1 × 1 box cage with one arm: 14 faces, none of them the box's own layout.
function armed() {
  const c = createCage({ box: { size: [40, 20, 20], segs: [2, 1, 1] } });
  c.extrude("+x:0,0", { by: 15, scale: 0.6, id: "arm" });
  return c;
}
const cube = () => createCage({ box: { size: [10, 10, 10] } }).snapshot();
const fromMesh = (mesh, rest = {}) => createCage({ mesh, ...rest });

describe("cage: mesh start", () => {
  it("rebuilds a cage from its own snapshot", () => {
    const snap = armed().snapshot();
    const c = fromMesh(snap);
    expect(isCage(c)).toBe(true);
    expect(c.snapshot()).toEqual(snap);
    expect(c.faces("arm").sort()).toEqual(["arm", "arm.s0", "arm.s1", "arm.s2", "arm.s3"]);
    expect(c.centroid("arm")).toEqual(armed().centroid("arm"));
  });
  it("names faces f0, f1, … when no ids are given", () => {
    const { points, faces } = cube();
    const c = fromMesh({ points, faces });
    expect(c.faces()).toEqual(["f0", "f1", "f2", "f3", "f4", "f5"]);
    expect(c.normal("f0")).toEqual(createCage({ box: { size: [10, 10, 10] } }).normal("+x:0,0"));
  });
  it("keeps creases", () => {
    const c = armed();
    c.crease("arm");
    const snap = c.snapshot();
    expect(snap.creases).toHaveLength(4);
    expect(fromMesh(snap).snapshot()).toEqual(snap);
  });
  it("copies its input: a later change to the data does not reach the cage", () => {
    const snap = cube();
    const c = fromMesh(snap);
    const before = c.snapshot();
    snap.points[0][0] = 99;
    snap.faces[0].reverse();
    expect(c.snapshot()).toEqual(before);
  });
  it("takes every cage change by id afterwards", () => {
    const c = fromMesh(armed().snapshot());
    const tip = c.extrude("arm", { by: 5, id: "tip" });
    c.move(tip, [0, 0, 2]);
    c.scale(tip, 0.5);
    c.rotate(tip, { axis: "x", deg: 20 });
    expect(c.faces("tip")).toHaveLength(5);
    expect(c.faces()).toHaveLength(18);
  });
});

describe("cage: mesh start refuses a mesh that is not one closed, outward quad surface", () => {
  const bad = (change, rest) => () => { const m = cube(); change(m); return fromMesh(m, rest); };
  it.each([
    ["no points", (m) => { delete m.points; }, /^cage: mesh\.points must be a list of \[x, y, z\] finite numbers/],
    ["a point that is not finite", (m) => { m.points[3] = [0, NaN, 0]; }, /^cage: mesh\.points\[3\] must be \[x, y, z\] finite numbers, not \[0,null,0\]/],
    ["no faces", (m) => { m.faces = []; }, /^cage: mesh\.faces must be a list of faces, each four point indices/],
    ["a triangle", (m) => { m.faces[2] = m.faces[2].slice(0, 3); }, /^cage: mesh\.faces\[2\] must be four different indices into mesh\.points/],
    ["an index out of range", (m) => { m.faces[1][0] = 8; }, /^cage: mesh\.faces\[1\] must be four different indices into mesh\.points \(0 to 7\)/],
    ["a repeated index", (m) => { m.faces[1][1] = m.faces[1][0]; }, /^cage: mesh\.faces\[1\] must be four different indices/],
    ["a missing face", (m) => { m.faces.pop(); m.ids.pop(); }, /^cage: mesh is not closed: the edge between points \d+ and \d+ has one face \(.+\)/],
    ["a face wound the other way", (m) => { m.faces[4].reverse(); }, /^cage: mesh faces "\+z:0,0" and ".+" wind opposite ways across the edge between points \d+ and \d+/],
    ["a flat mesh", (m) => { m.points.forEach((q) => { if (q[2] > 0) { q[0] /= 2; q[1] /= 2; } q[2] = 0; }); }, /^cage: mesh is flat \(its volume is zero\); a cage must enclose a volume/],
    ["every face wound inward", (m) => { m.faces.forEach((f) => f.reverse()); }, /^cage: mesh faces wind inward \(its volume is negative\); list each face's points counter-clockwise seen from outside/],
    ["a point no face uses", (m) => { m.points.push([50, 50, 50]); }, /^cage: mesh\.points\[8\] is used by no face/],
    ["two points in one place", (m) => { m.points[1] = m.points[0].slice(); }, /^cage: mesh face ".+" has an edge shorter than 0\.000001 mm/],
    ["ids of the wrong length", (m) => { m.ids.pop(); }, /^cage: mesh\.ids must be one id string per face \(6\), not 5/],
    ["a repeated id", (m) => { m.ids[1] = m.ids[0]; }, /^cage: mesh\.ids names "\+x:0,0" twice/],
    ["an empty id", (m) => { m.ids[1] = ""; }, /^cage: mesh\.ids\[1\] must be a non-empty string/],
    ["a crease that is no edge", (m) => { m.creases = [[0, 7]]; }, /^cage: mesh\.creases\[0\] \[0,7\] is not an edge of a face/],
    ["a crease that is not a pair", (m) => { m.creases = [[0]]; }, /^cage: mesh\.creases\[0\] must be two point indices/],
    ["an unknown field", (m) => { m.normals = []; }, /^cage: mesh has no field "normals"; it takes points, faces, ids and creases/],
  ])("%s", (_name, change, message) => {
    expect(bad(change)).toThrow(message);
  });
  it("more than one piece", () => {
    const a = cube(), b = cube();
    const mesh = {
      points: [...a.points, ...b.points.map(([x, y, z]) => [x + 30, y, z])],
      faces: [...a.faces, ...b.faces.map((f) => f.map((p) => p + 8))],
    };
    expect(() => fromMesh(mesh)).toThrow(/^cage: mesh is 2 separate pieces; start a cage for each/);
  });
  it("two pieces that meet at one point", () => {
    const a = cube(), b = cube();
    // b sits corner to corner with a and uses a's point for that corner.
    const far = a.points.findIndex((p) => p.every((x) => x === 5));
    const near = b.points.findIndex((p) => p.every((x) => x === -5));
    const moved = b.points.map(([x, y, z]) => [x + 10, y + 10, z + 10]);
    const index = (p) => (p === near ? far : 8 + p - (p > near ? 1 : 0));
    const mesh = {
      points: [...a.points, ...moved.filter((_, p) => p !== near)],
      faces: [...a.faces, ...b.faces.map((f) => f.map(index))],
    };
    expect(() => fromMesh(mesh)).toThrow(new RegExp(`^cage: mesh pinches at point ${far}: its faces do not make one ring around it`));
  });
  it("too many faces", () => {
    const big = createCage({ box: { size: [10, 10, 10], segs: [18, 18, 18] } }).snapshot();   // 1944 faces
    expect(() => fromMesh(big)).not.toThrow();
    const over = { points: big.points, faces: [...big.faces, ...Array.from({ length: 60 }, () => big.faces[0])] };
    expect(() => fromMesh(over)).toThrow(new RegExp(`^cage: mesh has 2004 faces, more than MAX_CAGE_FACES \\(${MAX_CAGE_FACES}\\)`));
  });
  it("a start that is not one of box and mesh", () => {
    expect(() => createCage({ box: { size: [1, 1, 1] }, mesh: cube() })).toThrow(/^cage: give box or mesh, not both/);
    expect(() => createCage({ spine: [{ at: [0, 0, 0], size: [2, 2] }, { at: [5, 0, 0], size: [2, 2] }], mesh: cube() }))
      .toThrow(/^cage: give spine or mesh, not both/);
    expect(() => createCage({})).toThrow(/^cage: createCage needs \{ box: \{ size, center\?, segs\? \} \}, \{ spine: \[\{ at, size \}, …\] \} or \{ mesh: \{ points, faces, ids\?, creases\? \} \}/);
    expect(() => createCage({ mesh: 3 })).toThrow(/^cage: mesh must be \{ points, faces, ids\?, creases\? \}/);
  });
  it("a mirror", () => {
    expect(() => fromMesh(cube(), { mirror: "yz" })).toThrow(/^cage: mirror is not available with a mesh start; give the whole mesh/);
  });
});

// A base cage and two "controls", each a list of per-point offsets: what a build does
// with a fitted model (points = base + Σ weight × offsets).
const base = armed().snapshot();
const lift = base.points.map((p) => (p[0] > 20 ? [0, 0, 6] : [0, 0, 0]));       // raise the arm's end
const widen = base.points.map((p) => [0, Math.sign(p[1]) * 2, 0]);             // push both sides out
const offsetPoints = (w) => base.points.map((p, i) => p.map((x, a) => x + w.lift * lift[i][a] + w.widen * widen[i][a]));
const offsetCage = (make, w) => make({ mesh: { ...base, points: offsetPoints(w) } });

describe("cage: per-point offsets through the mesh start", () => {
  it("puts every point where the build worked it out", () => {
    const c = offsetCage(createCage, { lift: 0.5, widen: 1 });
    expect(c.snapshot().points).toEqual(offsetPoints({ lift: 0.5, widen: 1 }));
    expect(c.snapshot().faces).toEqual(base.faces);
    expect(c.centroid("arm")[2]).toBeCloseTo(armed().centroid("arm")[2] + 3, 12);
  });
  it("matches the same change made by face id", () => {
    const byId = armed();
    byId.move("arm", [0, 0, 6]);
    expect(offsetCage(createCage, { lift: 1, widen: 0 }).snapshot()).toEqual(byId.snapshot());
  });
});

describe("k.subdiv of a mesh-start cage", () => {
  let k;
  beforeAll(async () => { const wasm = await Module(); wasm.setup(); k = createManifoldKernel(wasm, { quality: "preview" }); });
  it("builds the solid the same cage built by hand gives", () => {
    const a = k.subdiv(armed());
    const b = k.subdiv(k.cage({ mesh: clone(base) }));
    expect(b.volume()).toBe(a.volume());
    expect(b.boundingBox()).toEqual(a.boundingBox());
  });
  it("follows the offsets", () => {
    const rest = k.subdiv(offsetCage(k.cage, { lift: 0, widen: 0 }));
    const wide = k.subdiv(offsetCage(k.cage, { lift: 0, widen: 1 }));
    const up = k.subdiv(offsetCage(k.cage, { lift: 1, widen: 0 }));
    expect(wide.volume()).toBeGreaterThan(rest.volume() * 1.1);
    expect(up.boundingBox().max[2]).toBeGreaterThan(rest.boundingBox().max[2] + 0.5);   // the thin arm's end, raised past the body's top
    expect(up.cut(k.box({ size: [200, 200, 20], center: [0, 0, -15] })).volume()).toBeLessThan(up.volume());
  });
});

test("a change of offsets alone is a pose the cage drag can draw", () => {
  const ctx = { view: "v", p: {}, d: {} };
  const probe = (w) => probeSubPartPose({ build: (kk) => kk.subdiv(offsetCage(kk.cage, w)) }, ctx, { scope: "build" });
  const a = probe({ lift: 0, widen: 0 }), b = probe({ lift: 0.7, widen: 0.4 });
  for (const r of [a, b]) {
    expect(r.trusted).toBe(true);
    expect(r.cagePosable).toBe(true);
    expect(r.cages).toHaveLength(1);
  }
  expect(b.cages[0].points).toEqual(offsetPoints({ lift: 0.7, widen: 0.4 }));
  expect(a.shapeHash).toBe(b.shapeHash);
  expect(a.baseHash).not.toBe(b.baseHash);
});

test("a mesh start takes a mirrored cage's snapshot, reflected ids and all", () => {
  const half = createCage({ box: { size: [20, 10, 10], segs: [2, 1, 1] }, mirror: "yz" });
  half.extrude(["+x:0,0"], { by: 5, id: "arm" });
  const snap = half.snapshot();
  expect(snap.ids.some((id) => id.endsWith("~"))).toBe(true);
  const whole = createCage({ mesh: snap });
  expect(whole.snapshot()).toEqual(snap);
  // No mirror on a mesh start: a reflected id is one more face, and moves alone.
  whole.move(["arm:0~"], [-3, 0, 0]);
  expect(whole.bounds().min[0]).toBeCloseTo(snap.points.reduce((m, p) => Math.min(m, p[0]), Infinity) - 3, 9);
  expect(whole.bounds().max[0]).toBeCloseTo(half.bounds().max[0], 9);
});
