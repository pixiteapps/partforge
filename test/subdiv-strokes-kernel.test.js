// k.subdiv(cage, { detail, on }) on the Manifold kernel: strokes drawn on a body, and what a
// body with none keeps (docs/superpowers/specs/2026-12-30-surface-strokes-design.md,
// "Everything else it touches"). The strokes' own shape is tested in subdiv-stroke*.test.js;
// STEP, which needs OCCT, in step-subdiv-strokes-occt.test.js.
import { beforeAll, describe, expect, it } from "vitest";
import { strFromU8, unzipSync } from "fflate";
import { bootManifoldKernel, handle } from "../src/testing.js";
import { createCage, meshSubdiv } from "../src/framework/geometry/subdiv/index.js";
import { subdivPlan, applySubdivPlan, topologyKey } from "../src/framework/geometry/subdiv/surface.js";
import { applyRefined } from "../src/framework/geometry/subdiv/refine.js";
import { moveStrokes } from "../src/framework/geometry/subdiv/stroke-move.js";
import { readStrokes, strokeAmounts, strokedKey } from "../src/framework/geometry/subdiv/stroke-read.js";
import { snapToCorners, tiesFor, tiesHold, TIE_TOLERANCE } from "../src/framework/geometry/subdiv/ties.js";
import { encodePreviewGlb } from "../src/framework/gltf/encode-preview.js";
import { decodePreviewGlb } from "../src/framework/gltf/decode-preview.js";
import { createPreviewCages } from "../src/framework/preview-cage.js";
import { edgeCheck } from "./helpers/mesh-topology.js";
import { straight, handPose, detail as handDetail, CURLED, FIST } from "./helpers/skin-hand-strokes.js";

const CLOSED = { boundary: 0, nonManifold: 0, misoriented: 0 };
const kernels = {};
let k;
beforeAll(async () => {
  for (const quality of ["preview", "print"]) kernels[quality] = await bootManifoldKernel({ quality });
  k = kernels.preview;
}, 120_000);

const fold = (more) => ({ kind: "fold", path: [[-10, 0, 10], [10, 0, 10]], from: "+z", width: 2, depth: 0.5, ...more });
const soft = (more) => ({ kind: "soft", path: [[0, 4, 10], [8, 6, 10]], from: "+z", width: 6, height: 1, ...more });
const panel = (more) => ({ kind: "panel", path: [[-8, -9, 0], [8, -9, 0], [8, -4, 0], [-8, -4, 0]], from: "+z", height: 0.4, ...more });
const detail = [fold(), soft(), panel()];
const boxCage = (at = [0, 0, 0]) => createCage({ box: { size: [40, 30, 20], segs: [3, 2, 2], center: at } });
// The same box pulled out at one end, with the same faces.
const pulled = () => { const c = boxCage(); c.move("+x:0,0", 6); c.move("+x:1,1", 3); return c; };
const flatTool = (kk = k) => kk.box({ min: [-100, -100, -100], max: [100, 100, -7] });

// Builds inside a cache bracket, as the worker's job loop does.
const inBracket = (build, kk = k) => {
  kk.beginSubPart("x");
  try { return build(); } finally { kk.endSubPart(); }
};
const deliver = (build, kk = k) => {
  try { return inBracket(() => build().toMesh({ quality: "preview", ties: true }), kk); } finally { kk.cleanup(); }
};
const warningsOf = (kk = k) => kk.takeBuildWarnings();
const onePart = (build, more) => ({ meta: { title: "One" }, defaults: {}, parameters: [], views: { v: { label: "V" } }, parts: { body: { views: ["v"], build } }, ...more });
const run = async (part, msg, kk = k) => {
  const posts = [];
  await handle(kk, part, { view: "v", params: part.defaults, ...msg }, (m) => posts.push(m));
  expect(posts.find((m) => m.type === "error")).toBeUndefined();
  return posts;
};
const generate = async (part) => (await run(part, { type: "generate", subparts: ["body"] })).find((m) => m.type === "meshes").meshes[0];

// A stroked cage's mesh made again from its ties and its points alone, as a viewer would.
function redrawn({ level, stroked }, cage, options) {
  const snapshot = cage.snapshot(), lowered = readStrokes(options, snapshot);
  const plan = subdivPlan(lowered.on ?? snapshot, level), { refined, weights, ease } = stroked;
  const at = applyRefined(plan, refined, snapshot.points);
  return { positions: moveStrokes(at, refined.indices, weights, strokeAmounts(lowered), ease).positions, indices: refined.indices };
}
const plainMesh = ({ level }, cage) => { const s = cage.snapshot(), plan = subdivPlan(s, level); return { positions: applySubdivPlan(plan, s.points).positions, indices: plan.indices }; };

// Every vertex, placed from its tie on its own cage's mesh, is where it was delivered.
function expectTied({ ties, positions }, meshes) {
  const n = positions.length / 3, used = new Set();
  expect([ties.cage.length, ties.tri.length, ties.w.length]).toEqual([n, n, 2 * n]);
  let worst = 0;
  for (let v = 0; v < n; v++) {
    used.add(ties.cage[v]);
    const { positions: P, indices: I } = meshes[ties.cage[v]], w0 = ties.w[2 * v], w1 = ties.w[2 * v + 1];
    const off = [0, 1, 2].map((a) => [w0, w1, 1 - w0 - w1].reduce((s, x, c) => s + x * P[3 * I[3 * ties.tri[v] + c] + a], -positions[3 * v + a]));
    worst = Math.max(worst, Math.hypot(...off));
  }
  expect(worst, "worst distance from a tie's place to its vertex (mm)").toBeLessThanOrEqual(TIE_TOLERANCE);
  expect(used.size, "cages with vertices").toBe(meshes.length);
}

describe("a call with no strokes", () => {
  it("is k.subdiv(cage): one cache entry, the same bytes and the same ties", () => {
    const cage = boxCage(), today = meshSubdiv(cage.snapshot(), "preview");
    inBracket(() => {
      const plain = k.subdiv(cage), before = k.cacheStats();
      for (const options of [undefined, null, {}, { detail: [] }, { detail: [], on: boxCage() }]) expect(k.subdiv(cage, options)).toBe(plain);
      expect(k.cacheStats()).toEqual({ ...before, hits: before.hits + 5 });
    });
    const mesh = deliver(() => k.subdiv(cage, { detail: [] }));
    // Uncut, each delivered triangle is one triangle of meshSubdiv's own mesh.
    const faceTri = Int32Array.from({ length: mesh.ties.tri.length / 3 }, (_, t) => mesh.ties.tri[3 * t]);
    const { tri, w } = tiesFor({ positions: mesh.positions, faceTri, limitPositions: today.positions, limitIndices: today.indices });
    expect(mesh.ties).toEqual({ key: topologyKey(cage.snapshot()), level: today.level, tri, w });
    expect(mesh.positions).toEqual(deliver(() => k.subdiv(cage)).positions);
  });
});

describe("a stroked body", () => {
  const cage = boxCage();

  it.each(["preview", "print"])("is a closed solid that unions, cuts and labels at %s", (tier) => {
    const kk = kernels[tier], body = kk.subdiv(cage, { detail }), smooth = kk.subdiv(cage);
    expect(edgeCheck(body.toIndexedMesh().indices)).toEqual(CLOSED);
    expect(body.genus()).toBe(0);
    expect(body.boundingBox().max[2] - smooth.boundingBox().max[2]).toBeGreaterThan(0.6);   // the soft stroke
    const ball = kk.sphere(6).translate([20, 0, 0]);
    expect(body.union(ball).volume()).toBeGreaterThan(body.volume());
    expect(body.cut(flatTool(kk)).volume()).toBeLessThan(body.volume());
    expect(edgeCheck(body.union(ball).cut(flatTool(kk)).toIndexedMesh().indices)).toEqual(CLOSED);
    const labelled = body.label("skin").toMesh({ quality: tier });
    expect(labelled.features).toContain("skin");
  });

  it("is finer than the smooth body, and more so at print", () => {
    const count = (kk, options) => kk.subdiv(cage, options).toIndexedMesh().indices.length / 3;
    expect(count(k, { detail })).toBeGreaterThan(count(k));
    expect(count(kernels.print, { detail })).toBeGreaterThan(count(k, { detail }));
  });

  it("exports STL and 3MF", async () => {
    const part = onePart((kk) => kk.subdiv(cage, { detail }).cut(flatTool(kk)));
    const { parts: [stl] } = (await run(part, { type: "export-stl", parts: ["body"], quality: "print" }, kernels.print)).find((m) => m.type === "download-parts");
    const triangles = part.parts.body.build(kernels.print).toIndexedMesh().indices.length / 3;
    expect(new DataView(stl.data.buffer ?? stl.data).getUint32(80, true)).toBe(triangles);
    const file = (await run(part, { type: "export-3mf", parts: ["body"], quality: "print" }, kernels.print)).find((m) => m.type === "download");
    const model = strFromU8(unzipSync(new Uint8Array(file.data))["3D/3dmodel.model"]);
    expect(model.match(/<triangle /g)).toHaveLength(triangles);
  });

  it("is built again for another depth, width or `on`, and only then", () => {
    inBracket(() => {
      const body = k.subdiv(cage, { detail });
      expect(k.subdiv(boxCage(), { detail: [fold(), soft(), panel()] })).toBe(body);
      const others = [{ detail: [fold({ depth: 0.6 }), soft(), panel()] }, { detail: [fold({ width: 2.2 }), soft(), panel()] }, { detail, on: pulled() }];
      expect(new Set([body, ...others.map((o) => k.subdiv(cage, o))]).size).toBe(4);
    });
  });

  it("gives its warnings again on a cache hit", () => {
    const options = { detail: [...detail, fold({ name: "lost", path: [[200, 0, 0], [210, 0, 0]] })] };
    inBracket(() => {
      warningsOf();
      const first = k.subdiv(cage, options), told = warningsOf();
      expect(told).toEqual([expect.stringMatching(/^subdiv: stroke "lost" was left out: /)]);
      expect(k.subdiv(cage, options)).toBe(first);
      expect(warningsOf()).toEqual(told);
    });
  });

  it("refuses options that are wrong, naming the stroke", () => {
    expect(() => k.subdiv(cage, { detail: [fold({ depth: -1 })] })).toThrow(/^subdiv: detail\[0\] depth must be/);
    expect(() => k.subdiv(cage, { detail, on: createCage({ box: { size: [40, 30, 20] } }) })).toThrow(/^subdiv: the cage in `on` must have the same faces/);
  });

  it("reads the cage and `on` at the call", () => {
    const built = boxCage(), on = boxCage(), body = k.subdiv(built, { detail, on }), volume = body.volume();
    built.move("+z:0,0", 9); on.move("+z:0,0", 9);
    expect(body.volume()).toBe(volume);
  });

  it("takes strokes with creases, and then has no ties", () => {
    const creased = boxCage();
    creased.crease(["+z:0,0", "+z:1,0", "+z:2,0"], ["+z:0,1", "+z:1,1", "+z:2,1"]);
    const mesh = deliver(() => k.subdiv(creased, { detail: [soft(), panel()] }));
    expect(mesh.positions.length).toBeGreaterThan(deliver(() => k.subdiv(creased)).positions.length);
    expect(mesh.ties).toBeUndefined();
  });

  it("keeps the last placements in the kernel, for new poses and new depths", () => {
    const refinedOf = (kk, built, strokes) => deliver(() => kk.subdiv(built, { detail: strokes, on: cage }), kk).ties.cages[0].stroked.refined;
    const bent = boxCage();   // too little to need a finer level
    bent.move("-z:1,0", 1);
    const first = refinedOf(k, cage, detail);
    // Compared outside expect, which would print both on a failure.
    const kept = [[bent, detail], [cage, [fold({ depth: 0.2 }), soft({ height: -0.3 }), panel()]], [cage, [fold({ width: 2.4 }), soft(), panel()]]]
      .map(([built, strokes]) => refinedOf(k, built, strokes) === first);
    expect(kept).toEqual([true, true, false]);
    k.dropCache();
    expect(refinedOf(k, cage, detail) === first).toBe(false);
  });
});

describe("a click on a stroked body", () => {
  it("answers with the cage face under it", () => {
    // `on` lists the same faces in another order: the faces are the built cage's all the same.
    const cage = boxCage(), { points, faces, ids } = cage.snapshot();
    const on = createCage({ mesh: { points, faces: faces.toReversed(), ids: ids.toReversed() } });
    const { positions: P, indices: I, triFace, ids: named } = k._subdivSource(k.subdiv(cage, { detail, on }));
    expect(I.length).toBeGreaterThan(k._subdivSource(k.subdiv(cage)).indices.length);
    expect(triFace).toHaveLength(I.length / 3);
    const facing = { "+x": [0, 1], "-x": [0, -1], "+y": [1, 1], "-y": [1, -1], "+z": [2, 1], "-z": [2, -1] };
    for (let t = 0; t < triFace.length; t++) {
      const id = named[triFace[t]], [axis, way] = facing[id.slice(0, 2)];
      const middle = (P[3 * I[3 * t] + axis] + P[3 * I[3 * t + 1] + axis] + P[3 * I[3 * t + 2] + axis]) / 3;
      expect(way * middle, id).toBeGreaterThan(0);
    }
  });

  it("names the parameters of that face, through the wrapper a generate job builds with", async () => {
    const part = (options) => onePart((kk, p) => {
      const c = kk.cage({ box: { size: [40, 30, 20], segs: [3, 2, 2] } }), on = kk.cage({ box: { size: [40, 30, 20], segs: [3, 2, 2] } });
      c.move("-z:1,0", p.sole);
      return kk.subdiv(c, options(p, on));
    }, { defaults: { sole: 2, deep: 0.5 }, parameters: [{ id: "s", title: "S", controls: ["sole", "deep"].map((key) => ({ key, type: "slider", min: 0, max: 5, step: 0.1 })) }] });
    const keysAt = (mesh, z) => {   // of the triangle lowest or highest in z
      const P = mesh.positions, height = (t) => z * (P[9 * t + 2] + P[9 * t + 5] + P[9 * t + 8]);
      let best = 0;
      for (let t = 1; t < P.length / 9; t++) if (height(t) > height(best)) best = t;
      return mesh.origins[mesh.originIds[best] - 1];
    };
    const mesh = await generate(part((p, on) => ({ on, detail: [fold({ depth: p.deep }), soft()] })));
    expect(mesh.positions.length).toBeGreaterThan((await generate(part(() => undefined))).positions.length);
    expect(keysAt(mesh, -1)).toEqual(expect.arrayContaining(["sole", "deep"]));
    expect(keysAt(mesh, 1)).toEqual(["deep"]);
  });
});

describe("a stroked body's ties", () => {
  const cage = boxCage(), on = cage, options = { detail, on };

  it("are the several-cage shape, with what a drag needs to draw the strokes again", () => {
    const mesh = deliver(() => k.subdiv(pulled(), options).cut(flatTool())), { ties } = mesh;
    expect(Object.keys(ties).sort()).toEqual(["cage", "cages", "tri", "w"]);
    const lowered = readStrokes(options, pulled().snapshot());
    expect(ties.cages).toEqual([{ key: strokedKey(topologyKey(pulled().snapshot()), lowered), level: expect.any(Number), stroked: { refined: expect.any(Object), weights: expect.any(Object), ease: null } }]);
    expect(structuredClone(ties)).toEqual(ties);   // it is posted from a worker
    expectTied(mesh, [redrawn(ties.cages[0], pulled(), options)]);
  });

  it("hold with no `on` too, and through a label", () => {
    const mesh = deliver(() => k.subdiv(cage, { detail }).label("skin"));
    expectTied(mesh, [redrawn(mesh.ties.cages[0], cage, { detail })]);
  });

  it("tie two stroked cages and a plain one unioned", () => {
    const shifted = (x) => detail.map((s) => ({ ...s, path: s.path.map((p) => [p[0] + x, p[1], p[2]]) }));
    const cages = [boxCage(), boxCage([34, 0, 0]), boxCage([68, 0, 0])], strokes = [{ detail }, { detail: shifted(34) }, undefined];
    const mesh = deliver(() => k.union(cages.map((c, i) => k.subdiv(c, strokes[i]))));
    expect(mesh.ties.cages.map((c) => Object.keys(c))).toEqual([["key", "level", "stroked"], ["key", "level", "stroked"], ["key", "level"]]);
    expect(mesh.ties.cages[2].key).toBe(topologyKey(cages[2].snapshot()));
    expectTied(mesh, mesh.ties.cages.map((c, i) => (c.stroked ? redrawn(c, cages[i], strokes[i]) : plainMesh(c, cages[i]))));
  });

  it("are not in a cached preview's file, which holds the stroked shape", async () => {
    const part = onePart((kk) => kk.subdiv(kk.cage({ box: { size: [40, 30, 20], segs: [3, 2, 2] } }), { detail }));
    const mesh = await generate(part), { ties, ...plain } = mesh;
    expect(ties.cages).toHaveLength(1);
    const glb = await encodePreviewGlb({ meshes: [mesh], part, view: "v", params: {} });
    expect(Buffer.from(glb).equals(Buffer.from(await encodePreviewGlb({ meshes: [plain], part, view: "v", params: {} })))).toBe(true);
    const { meshes } = await decodePreviewGlb(glb);
    expect(meshes[0]).not.toHaveProperty("ties");
    expect(createPreviewCages(part, "v", {}, meshes).names()).toEqual([]);
    const top = (P) => P.reduce((z, x, i) => (i % 3 === 2 ? Math.max(z, x) : z), -Infinity);
    expect(top(meshes[0].positions)).toBeCloseTo(top(mesh.positions), 2);
    expect(top(meshes[0].positions) - k.subdiv(boxCage()).boundingBox().max[2]).toBeGreaterThan(0.6);
  });

  it.each([["at rest", {}], ["curled", CURLED], ["in a fist", FIST]])("tie a hand %s", (_, params) => {
    // As skin-hand builds it: cut flat under the wrist.
    const points = handPose(params), built = createCage({ mesh: { points: points.points, faces: points.faces, ids: points.ids } });
    const flat = Math.min(...points.points.map((p) => p[2])) + 9;
    const mesh = deliver(() => k.subdiv(built, { detail: handDetail, on: straight }).cut(k.box({ min: [-200, -200, flat - 30], max: [200, 200, flat] })));
    expect(mesh.ties, "ties").toBeTruthy();
    expectTied(mesh, [redrawn(mesh.ties.cages[0], built, { detail: handDetail, on: straight })]);
  });
});

describe("a stroked body delivered by a generate job", () => {
  // As a worker posts it: what the job lists is transferred, which empties it on this side.
  const posted = async (part, params) => {
    const out = [];
    await handle(k, part, { type: "generate", view: "v", subparts: ["body"], params }, (m, transfer) => out.push(structuredClone(m, { transfer: transfer ?? [] })));
    return out.find((m) => m.type === "meshes").meshes[0];
  };

  it("sends copies of what the kernel keeps: the next delivery has the same ties", async () => {
    const part = { ...onePart((kk, p) => kk.subdiv(boxCage(), { detail: [fold({ depth: p.depth }), soft(), panel()], on: pulled() })), defaults: { depth: 0.5 } };
    const first = await posted(part, { depth: 0.5 }), [{ stroked }] = first.ties.cages;
    expect(stroked.weights.vertex.length).toBeGreaterThan(0);
    expect(stroked.refined.indices.length).toBeGreaterThan(0);
    // The same body again, and one that shares its placement and nothing else.
    expect((await posted(part, { depth: 0.5 })).ties).toEqual(first.ties);
    const deeper = await posted(part, { depth: 0.8 });
    expect(deeper.ties.cages[0].stroked.refined).toEqual(stroked.refined);
    expect(deeper.ties.cages[0].stroked.weights).toEqual(stroked.weights);
  });
});

describe("snapToCorners", () => {
  // A sliver 1e-4 mm high near x = 100, where one float32 step is 7.6e-6 mm.
  const step = 2 ** -17;
  const sliver = { positions: Float64Array.of(100, 0, 0, 101, 0, 0, 100.5, 1e-4, 0), indices: Uint32Array.of(0, 1, 2) };
  const tie = (...at) => {
    const positions = Float32Array.from(at.flat());
    const t = tiesFor({ positions, faceTri: Int32Array.of(0), limitPositions: sliver.positions, limitIndices: sliver.indices });
    return { positions, ties: { tri: t.tri, w: t.w } };
  };

  it("gives a vertex a rounding error away from a corner that corner's exact weights", () => {
    const { positions, ties } = tie([100 - step, -1e-6, 0], [101, step, 0], [100.5, 1e-4, step]);
    expect(tiesHold(ties, positions, sliver.positions, sliver.indices)).toBe(false);
    snapToCorners(ties, positions, sliver.positions, sliver.indices);
    expect([...ties.w]).toEqual([1, 0, 0, 1, 0, 0]);
    expect(tiesHold(ties, positions, sliver.positions, sliver.indices)).toBe(true);
  });

  it("leaves every other vertex as it is", () => {
    const { positions, ties } = tie([100 + 4 * step, 0, 0], [100.5, 0, 0], [100.5, 5e-5, 0]);
    const w = ties.w.slice();
    snapToCorners(ties, positions, sliver.positions, sliver.indices);
    expect(ties.w).toEqual(w);
  });

  it("never moves one farther than a tie may be off, however far out the body lies", () => {
    const far = { positions: Float64Array.of(1e5, 0, 0, 1e5 + 1, 0, 0, 1e5, 1, 0), indices: Uint32Array.of(0, 1, 2) };
    const positions = Float32Array.of(1e5 + 2 ** -7, 0, 0, 1e5 + 1, 0, 0, 1e5, 1, 0);   // one step out there
    const { tri, w } = tiesFor({ positions, faceTri: Int32Array.of(0), limitPositions: far.positions, limitIndices: far.indices });
    const ties = { tri, w: w.slice() };
    snapToCorners(ties, positions, far.positions, far.indices);
    expect(ties.w).toEqual(w);
  });
});
