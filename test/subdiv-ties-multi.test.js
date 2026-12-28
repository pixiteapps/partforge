// Ties for a body made of several k.subdiv cages (docs/superpowers/specs/2026-12-27-multi-
// cage-drag-design.md, "2. Ties for several cages"): a `cage` index per vertex beside `tri`
// and `w`, up to MAX_TIED_CAGES bodies, and no top-level key or level. One cage keeps the
// shape it had. The consumers that store or read one cage's ties take the several-cage
// shape as no ties: each is tested here with ties a real union delivered, but for
// preview-cage.js and measure(), which are handed that shape on a one-cage body, so that
// nothing but the ties can be what refuses it.
import { beforeAll, describe, expect, test, vi } from "vitest";
import { bootManifoldKernel, handle } from "../src/testing.js";
import { subdivide, topologyKey } from "../src/framework/geometry/subdiv/surface.js";
import { MAX_TIED_CAGES, TIE_TOLERANCE, tiesFor, tiesForCages, tiesHoldFor } from "../src/framework/geometry/subdiv/ties.js";
import { encodePreviewGlb } from "../src/framework/gltf/encode-preview.js";
import { decodePreviewGlb } from "../src/framework/gltf/decode-preview.js";
import { createPreviewCages } from "../src/framework/preview-cage.js";
import { probePoses } from "../src/framework/pose-probe.js";
import { tiesFitCages } from "../src/framework/skin/cage-deform.js";
import { measure } from "../src/framework/oracle/measure.js";
import { quadSphere } from "./helpers/quad-sphere.js";

let k;
beforeAll(async () => { k = await bootManifoldKernel({ quality: "preview" }); }, 120_000);

// A quadSphere moved by its POINTS (a translate on the solid makes the body ineligible).
const ball = (n, r, [x, y, z] = [0, 0, 0]) => {
  const { points, faces } = quadSphere(n, r);
  return { points: points.map((p) => [p[0] + x, p[1] + y, p[2] + z]), faces };
};
const body = (mesh) => k.subdiv(k.cage({ mesh }));
const big = () => ball(6, 30), small = () => ball(4, 10, [28, 0, 0]);
// Builds inside a cache bracket, as the worker's job loop does, and delivers with ties.
const deliver = (build) => {
  k.beginSubPart("x");
  try { return build().toMesh({ quality: "preview", ties: true }); }
  finally { k.endSubPart(); k.cleanup?.(); }
};
const restOf = (mesh, level) => subdivide(k.cage({ mesh }).snapshot(), level);

// Checks the several-cage shape against the source meshes, in the ties' own cage order:
// every vertex, placed from (cage, tri, w) on its cage's rest limit mesh, is where it was
// delivered. Written out here rather than through tiesHoldFor, which is what sent them.
function expectTied(m, meshes) {
  const { ties } = m, n = m.positions.length / 3;
  expect(ties, "ties").toBeTruthy();
  expect(Object.keys(ties).sort()).toEqual(["cage", "cages", "tri", "w"]);
  expect(ties.cage).toBeInstanceOf(Uint8Array);
  expect(ties.tri).toBeInstanceOf(Uint32Array);
  expect(ties.w).toBeInstanceOf(Float32Array);
  expect([ties.cage.length, ties.tri.length, ties.w.length]).toEqual([n, n, 2 * n]);
  expect(ties.cages.map((c) => c.key)).toEqual(meshes.map((mesh) => topologyKey(k.cage({ mesh }).snapshot())));
  const rest = meshes.map((mesh, j) => restOf(mesh, ties.cages[j].level));
  const used = new Array(meshes.length).fill(0);
  let worst = 0;
  for (let v = 0; v < n; v++) {
    const j = ties.cage[v], { positions: P, indices: I } = rest[j];
    used[j]++;
    const w0 = ties.w[2 * v], w1 = ties.w[2 * v + 1], ws = [w0, w1, 1 - w0 - w1];
    const at = [0, 1, 2].map((a) => ws.reduce((s, x, c) => s + x * P[3 * I[3 * ties.tri[v] + c] + a], 0));
    worst = Math.max(worst, Math.hypot(...at.map((x, a) => x - m.positions[3 * v + a])));
  }
  expect(worst, "worst distance from a tie's place to its vertex (mm)").toBeLessThanOrEqual(TIE_TOLERANCE);
  for (const c of used) expect(c, "vertices per cage").toBeGreaterThan(0);
}

describe("toMesh({ ties: true })", () => {
  test("one cage: the shape it always had", () => {
    const m = deliver(() => body(big()));
    expect(Object.keys(m.ties)).toEqual(["key", "level", "tri", "w"]);
    // Uncut, each delivered triangle is one limit triangle, whole: tiesFor on a
    // self-made faceID gives the very same arrays.
    const rest = restOf(big(), m.ties.level);
    const faceTri = Int32Array.from({ length: m.ties.tri.length / 3 }, (_, t) => m.ties.tri[3 * t]);
    const { tri, w, untied } = tiesFor({ positions: m.positions, faceTri, limitPositions: rest.positions, limitIndices: rest.indices });
    expect(untied).toBe(0);
    expect(m.ties).toEqual({ key: topologyKey(k.cage({ mesh: big() }).snapshot()), level: m.ties.level, tri, w });
  });

  test("two cages unioned", () => {
    const m = deliver(() => body(big()).union(body(small())));
    expect(m.ties?.cages).toHaveLength(2);
    expectTied(m, [big(), small()]);
  });

  test("the union cut by a box: the cut face is tied too, from both cages", () => {
    // The plane z = -3 crosses both balls and the seam between them.
    const m = deliver(() => body(big()).union(body(small())).cut(k.box({ min: [-200, -200, -200], max: [200, 200, -3] })));
    expectTied(m, [big(), small()]);
    const capCages = new Set();
    for (let t = 0; t < m.ties.cage.length; t += 3) {
      if (![0, 1, 2].every((c) => Math.abs(m.positions[3 * (t + c) + 2] + 3) < 1e-6)) continue;
      for (let c = 0; c < 3; c++) capCages.add(m.ties.cage[t + c]);
    }
    expect([...capCages].sort()).toEqual([0, 1]);
  });

  test("a label on one body, and on the union", () => {
    // Manifold orders runs by id, and a label() gives its run a newer one: the small ball is first.
    expectTied(deliver(() => body(big()).label("head").union(body(small()))), [small(), big()]);
    expectTied(deliver(() => body(big()).union(body(small())).label("all")), [big(), small()]);
  });

  test("two cages with the same faces: two entries with one key", () => {
    const at = [ball(5, 12), ball(5, 12, [18, 0, 0])];
    const m = deliver(() => body(at[0]).union(body(at[1])));
    expectTied(m, at);
    expect(m.ties.cages[0].key).toBe(m.ties.cages[1].key);
  });

  const row = (count) => Array.from({ length: count }, (_, i) => ball(2, 5, [i * 7, 0, 0]));
  test("MAX_TIED_CAGES cages are tied, one more is not", () => {
    expect(MAX_TIED_CAGES).toBe(8);
    expectTied(deliver(() => k.union(row(8).map(body))), row(8));
    expect(deliver(() => k.union(row(9).map(body))).ties).toBeUndefined();
  });

  test("one body translated before the union: none", () => {
    expect(deliver(() => body(big()).union(body(ball(4, 10)).translate([28, 0, 0]))).ties).toBeUndefined();
    expect(deliver(() => body(big()).translate([1, 0, 0]).union(body(small()))).ties).toBeUndefined();
  });

  // Every vertex is still within the tie tolerance of its own surface, so only the rule that
  // each body sits where its cage put it can say no.
  test("one body moved by less than the tie tolerance: none", () => {
    const by = TIE_TOLERANCE / 4;
    expect(deliver(() => body(big()).union(body(ball(4, 10)).translate([by, 0, 0]))).ties).toBeUndefined();
    expect(deliver(() => body(big()).translate([by, 0, 0]).union(body(small()))).ties).toBeUndefined();
  });

  test("a plain solid unioned on: none", () => {
    expect(deliver(() => body(big()).union(body(small())).union(k.sphere(8).translate([0, 0, 30]))).ties).toBeUndefined();
  });
});

describe("tiesForCages and tiesHoldFor", () => {
  // Two one-triangle cages 100 mm apart, a skin triangle on each, and a cap triangle whose
  // first two corners sit on cage 0's skin and the last on cage 1's.
  const cages = [0, 100].map((x) => ({ positions: Float64Array.of(x, 0, 0, x + 10, 0, 0, x, 10, 0), indices: Uint32Array.of(0, 1, 2) }));
  const positions = Float32Array.of(
    1, 1, 0, 4, 1, 0, 1, 4, 0,
    101, 1, 0, 104, 1, 0, 101, 4, 0,
    1, 1, 0, 4, 1, 0, 101, 1, 0);
  const faceTri = Int32Array.of(0, 0, -1), faceCage = Uint8Array.of(0, 1, 0);

  test("a cap vertex takes the tie, and the cage, of the skin vertex it sits on", () => {
    const t = tiesForCages({ positions, faceTri, faceCage, cages });
    expect(t.untied).toBe(0);
    expect([...t.cage]).toEqual([0, 0, 0, 1, 1, 1, 0, 0, 1]);
    expect(tiesHoldFor(t, positions, cages)).toBe(true);
  });

  test("a cap vertex on no cage is untied", () => {
    const p = positions.slice(); p[24] = 50;
    expect(tiesForCages({ positions: p, faceTri, faceCage, cages }).untied).toBe(1);
  });

  test("one vertex off its own cage, or a cage index past the list, fails", () => {
    const t = tiesForCages({ positions, faceTri, faceCage, cages });
    for (const j of [0, 7]) {
      const cage = t.cage.slice(); cage[4] = j;
      expect(tiesHoldFor({ ...t, cage }, positions, cages)).toBe(false);
    }
  });
});

test("the generate job transfers a several-cage delivery's arrays, the cage list included", async () => {
  const part = {
    meta: { title: "Two" }, defaults: {}, parameters: [], views: { v: { label: "V" } },
    parts: { body: { views: ["v"], build: (kk) => kk.subdiv(kk.cage({ mesh: big() })).union(kk.subdiv(kk.cage({ mesh: small() }))) } },
  };
  const posted = [];
  await handle(k, part, { type: "generate", subparts: ["body"], view: "v", params: {} }, (m, transfer = []) => posted.push([m, transfer]));
  const [{ meshes: [{ ties }] }, transfer] = posted.find(([m]) => m.type === "meshes");
  expect(ties.cages).toHaveLength(2);
  for (const array of [ties.cage, ties.tri, ties.w]) expect(transfer).toContain(array.buffer);
});

describe("the one-cage consumers take several-cage ties as no ties", () => {
  const swing = {
    meta: { title: "Swing", backend: "manifold" },
    defaults: { out: 0 },
    handles: { pull: { point: () => [0, 0, 0], drag: "point", params: ["out"] } },
    views: { v: { label: "V" } },
    parts: { body: { label: "Body", views: ["v"], build: (kk, p) => {
      const c = kk.cage({ box: { size: [20, 20, 20] } });
      c.extrude("+x:0,0", { by: 8 + p.out });
      return kk.subdiv(c);
    } } },
    parameters: [{ id: "pose", title: "Pose", controls: [{ key: "out", label: "Out", min: 0, max: 20, step: 1 }] }],
  };
  // The same ties in the several-cage shape, the one cage named twice.
  const asSeveral = ({ key, level, tri, w, ...rest }) =>
    ({ ...rest, cages: [{ key, level }, { key, level }], cage: new Uint8Array(tri.length), tri, w });
  const generate = async (part, view) => {
    const post = vi.fn();
    await handle(k, part, { type: "generate", subparts: Object.keys(part.parts), view, params: part.defaults }, post);
    return post.mock.calls.map(([m]) => m).find((m) => m.type === "meshes");
  };

  test("the preview encoder writes the bytes it writes for a mesh with none", async () => {
    const part = { ...swing, parts: { body: { views: ["v"], build: (kk) =>
      kk.subdiv(kk.cage({ mesh: big() })).union(kk.subdiv(kk.cage({ mesh: small() }))) } } };
    const { meshes: [m] } = await generate(part, "v");
    expect(m.ties.cages).toHaveLength(2);
    const { ties, ...plain } = m;
    const glb = await encodePreviewGlb({ meshes: [m] });
    expect(Buffer.from(glb).equals(Buffer.from(await encodePreviewGlb({ meshes: [plain] })))).toBe(true);
    expect((await decodePreviewGlb(glb)).meshes[0]).not.toHaveProperty("ties");
  });

  test("a cached preview makes no re-posable body from them", async () => {
    const { meshes } = await generate(swing, "v");
    const file = await decodePreviewGlb(await encodePreviewGlb({ meshes, part: swing, view: "v", params: swing.defaults }));
    expect(createPreviewCages(swing, "v", swing.defaults, file.meshes).names()).toEqual(["body"]);
    // A list of one cage too: it fits the part's one snapshot (tiesFitCages takes it), so only
    // the module's own rule, a top-level key, can refuse it.
    const listed = ({ key, level, tri, w, ...rest }) => ({ ...rest, cages: [{ key, level }], cage: new Uint8Array(tri.length), tri, w });
    const { cages: snapshots } = probePoses(swing, "v", swing.defaults, { scope: "build" }).get("body");
    expect(tiesFitCages(snapshots, listed(file.meshes[0].ties))).toBe(true);
    for (const shape of [asSeveral, listed]) {
      const several = file.meshes.map((m) => ({ ...m, ties: shape(m.ties) }));
      const cages = createPreviewCages(swing, "v", swing.defaults, several);
      expect(cages.names()).toEqual([]);
      expect([...cages.keys()]).toEqual([]);
    }
  });

  test("measure() reports no key for them: the handle is hidden in a preview", () => {
    const read = (kernel) => measure(kernel, swing, "v", {}, { previewHandles: true }).previewHandles;
    expect(read(k)).toEqual({ shown: ["pull"], hidden: {} });
    let asked = 0;
    const several = Object.assign(Object.create(k), { subdiv: (c) => {
      const s = k.subdiv(c);
      return new Proxy(s, { get: (t, prop) => prop !== "toMesh" ? Reflect.get(t, prop) : (o) => {
        const m = t.toMesh(o);
        if (m.ties) asked++;
        return m.ties ? { ...m, ties: asSeveral(m.ties) } : m;
      } });
    } });
    expect(read(several)).toEqual({ shown: [], hidden: { pull: "out rebuilds body" } });
    expect(asked).toBeGreaterThan(0);
  });
});
