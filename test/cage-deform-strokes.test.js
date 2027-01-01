// Re-posing a stroked cage body (docs/superpowers/specs/2026-12-30-surface-strokes-design.md,
// "Dragging"): the skin controller's base takes the refinement, the weights and the easing the
// kernel sent with the ties, and draws the strokes at every pose of the cage and at every
// amount. A shape of stroke the base was not made with is refused.
import { beforeAll, describe, expect, test } from "vitest";
import { bootManifoldKernel } from "../src/testing.js";
import { probeSubPartPose } from "../src/framework/pose-probe-core.js";
import { applyRefined } from "../src/framework/geometry/subdiv/refine.js";
import { moveStrokes } from "../src/framework/geometry/subdiv/stroke-move.js";
import { readStrokes, strokeAmounts } from "../src/framework/geometry/subdiv/stroke-read.js";
import { meshStroked } from "../src/framework/geometry/subdiv/index.js";
import { subdivPlan } from "../src/framework/geometry/subdiv/surface.js";
import { TIE_TOLERANCE } from "../src/framework/geometry/subdiv/ties.js";
import { cagePoseValidity, deformCage, makeCageBase, placeVertices, restCrosses, tiesAgree, tiesFitCages } from "../src/framework/skin/cage-deform.js";
import { CURLED, detail as handDetail, handCage, handPose, straight } from "./helpers/skin-hand-strokes.js";
import { quadSphere } from "./helpers/quad-sphere.js";

let k;
beforeAll(async () => { k = await bootManifoldKernel({ quality: "preview" }); }, 120_000);

const deliver = (build) => {
  k.beginSubPart("x");
  try { return build(k).toMesh({ quality: "preview", ties: true }); } finally { k.endSubPart(); k.cleanup(); }
};
const entry = (build) => probeSubPartPose({ build }, { view: "v", p: {}, d: {} }, { scope: "build" });
// A build's delivery and the base the controller makes of it.
const baseOf = (build) => {
  const mesh = deliver(build), { cages } = entry(build);
  return { mesh, cages, base: makeCageBase(cages, mesh.ties, mesh.positions) };
};
const drawn = (base, cages) => {
  const n = 3 * base.ties.tri.length, P = new Float32Array(n), N = new Float32Array(n);
  expect(deformCage(base, cages, P, N)).toBe(true);
  return { P, N };
};
const refuses = (base, cages) => {
  const n = 3 * base.ties.tri.length, P = new Float32Array(n).fill(7), N = new Float32Array(n).fill(7);
  expect(deformCage(base, cages, P, N)).toBe(false);
  expect(P.every((x) => x === 7) && N.every((x) => x === 7)).toBe(true);
  expect(cagePoseValidity(base, cages)).toBeUndefined();
};
const gap = (P, Q, v) => Math.hypot(P[3 * v] - Q[3 * v], P[3 * v + 1] - Q[3 * v + 1], P[3 * v + 2] - Q[3 * v + 2]);
const farthest = (P, Q) => { let far = 0; for (let v = 0; v < P.length / 3; v++) far = Math.max(far, gap(P, Q, v)); return far; };
const degrees = (N, M, v, u = v) => {
  const [a, b] = [[N, v], [M, u]].map(([A, i]) => [A[3 * i], A[3 * i + 1], A[3 * i + 2]]), l = Math.hypot(...a) * Math.hypot(...b);
  return Math.acos(Math.min(1, (a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / l)) * 180 / Math.PI;
};

describe("a hand, stroked", () => {
  const build = (params, more = {}) => (kk) => kk.subdiv(handCage(kk.cage, params), { detail: handDetail, on: straight, ...more });
  const poseOf = (params, more) => entry(build(params, more)).cages;
  let mesh, base;
  beforeAll(() => { ({ mesh, base } = baseOf(build({}))); }, 60_000);

  test("its ties make a base that agrees with the delivery", () => {
    expect(mesh.ties.cages).toHaveLength(1);
    expect(mesh.ties.cages[0].stroked).toBeTruthy();
    expect(tiesFitCages(poseOf({}), mesh.ties)).toBe(true);
    expect(tiesAgree(base, mesh.positions)).toBe(true);
    const off = mesh.positions.slice(); off[0] += 0.01;
    expect(tiesAgree(base, off)).toBe(false);
  });

  test("at the base's own pose the delivery comes back, normals and all", () => {
    const { P, N } = drawn(base, poseOf({}));
    expect(farthest(P, mesh.positions)).toBeLessThanOrEqual(TIE_TOLERANCE);
    // Where the skin folds more sharply than its crease angle, the exact build shades a hard
    // edge: one place, several normals. A drag has one normal a place, as on any cage body,
    // and it lies among them: no farther from any than they are from each other.
    const place = (v) => `${mesh.positions[3 * v]},${mesh.positions[3 * v + 1]},${mesh.positions[3 * v + 2]}`;
    const places = new Map();
    for (let v = 0; v < P.length / 3; v++) {
      const at = place(v);
      if (places.has(at)) places.get(at).push(v); else places.set(at, [v]);
    }
    let worst = 0, onHard = 0, outside = 0;
    for (const corners of places.values()) {
      const off = Math.max(...corners.map((v) => degrees(N, mesh.normals, v)));
      if (corners.every((v) => degrees(mesh.normals, mesh.normals, v, corners[0]) <= 0.1)) { worst = Math.max(worst, off); continue; }
      onHard += corners.length;
      const spread = Math.max(...corners.flatMap((v) => corners.map((u) => degrees(mesh.normals, mesh.normals, v, u))));
      outside = Math.max(outside, off - spread);
    }
    expect(worst, "degrees from the delivered normal").toBeLessThan(0.1);
    expect(outside, "degrees outside the delivered normals' spread").toBeLessThan(0.1);
    expect(onHard / (P.length / 3), "share of vertices on a hard edge").toBeLessThan(0.0005);
  });

  // Every delivered vertex, placed from its tie on an exact build of the same pose.
  const expectExact = (from, params, own) => {
    const snapshot = handPose(params), lowered = readStrokes({ detail: handDetail, on: straight }, snapshot);
    const exact = meshStroked(snapshot, "preview", lowered), { refined, weights } = exact.stroked, { ease } = from.ties.cages[0].stroked;
    const smooth = applyRefined(subdivPlan(straight.snapshot(), exact.level), refined, snapshot.points);
    const at = moveStrokes(smooth, exact.indices, weights, strokeAmounts(lowered), ease);
    if (own) expect(at.positions).toEqual(exact.positions);   // the build eased what the base did
    const n = 3 * from.ties.tri.length, Q = new Float32Array(n), M = new Float32Array(n);
    placeVertices(from.ties, null, exact.indices, at.positions, at.normals, Q, M);
    const { P, N } = drawn(from, poseOf(params));
    expect(farthest(P, Q)).toBeLessThanOrEqual(TIE_TOLERANCE);
    let worst = 0;
    for (let v = 0; v < n / 3; v++) worst = Math.max(worst, degrees(N, M, v));
    expect(worst).toBeLessThan(0.1);
    return P;
  };

  test("at a 40° index curl it is an exact build of that pose, with the base's easing", () => {
    const P = expectExact(base, { indexCurl: 40 });
    expect(farthest(P, mesh.positions), "how far the finger moved").toBeGreaterThan(10);
  });

  test("a base with eased strokes keeps their easing at another pose", () => {
    const curled = baseOf(build(CURLED));
    const { ease } = curled.mesh.ties.cages[0].stroked;
    expect(ease.some((x) => x < 1)).toBe(true);
    expect(tiesAgree(curled.base, curled.mesh.positions)).toBe(true);
    expectExact(curled.base, CURLED, true);
    expectExact(curled.base, { ...CURLED, indexCurl: 40 });
  }, 60_000);

  test("a pose is judged on its smooth surface: the same verdict with strokes and without", () => {
    const plain = (params) => (kk) => kk.subdiv(handCage(kk.cage, params));
    const smooth = baseOf(plain({}));
    const poses = [{}, CURLED, { indexKnuckle: 90, indexCurl: 100, thumbCurl: 40, thumbOppose: 80 }, { indexKnuckle: 90 }, { indexKnuckle: 90, middleKnuckle: 0, thumbOppose: 80, thumbCurl: 90 }];
    const verdicts = poses.map((params) => cagePoseValidity(smooth.base, entry(plain(params)).cages));
    expect(new Set(verdicts.map((v) => v === null)).size, "a pose of each kind").toBe(2);
    expect(poses.map((params) => cagePoseValidity(base, poseOf(params)))).toEqual(verdicts);
    expect(restCrosses(base)).toBe(restCrosses(smooth.base));
  });
});

const FOLDS = [-8, 8].map((x) => ({ kind: "fold", path: [[x, -8, 10], [x, 8, 10]], from: "+z", width: 1.5, depth: 0.4 }));
const boxOf = (make, { lift = 0 } = {}) => {
  const c = make({ box: { size: [40, 30, 20], segs: [3, 2, 2] } });
  c.move("+z:1,1", [0, 0, lift]);
  return c;
};
const box = ({ detail = FOLDS, lift, on = true, at = [0, 0, 0] } = {}) => (kk) =>
  kk.subdiv(boxOf(kk.cage, { lift }), { detail, ...(on ? { on: boxOf(kk.cage) } : {}) });

describe("two folds on a box", () => {
  let mesh, cages, base;
  beforeAll(() => { ({ mesh, cages, base } = baseOf(box())); });

  test("a new depth moves the vertices of that stroke and no other", () => {
    const deeper = entry(box({ detail: [FOLDS[0], { ...FOLDS[1], depth: 0.8 }] })).cages;
    const { P } = drawn(base, deeper);
    let moved = 0;
    for (let v = 0; v < P.length / 3; v++) {
      if (gap(P, mesh.positions, v) <= TIE_TOLERANCE) continue;
      moved = Math.max(moved, gap(P, mesh.positions, v));
      expect(mesh.positions[3 * v]).toBeGreaterThan(2);
    }
    expect(moved).toBeGreaterThan(0.3);
    expect(moved).toBeLessThan(0.45);
    expect(cagePoseValidity(base, deeper)).toBeNull();
  });

  test("a depth of 0 is the smooth surface", () => {
    const { P } = drawn(base, entry(box({ detail: FOLDS.map((f) => ({ ...f, depth: 0 })) })).cages);
    const { refined } = mesh.ties.cages[0].stroked, plan = subdivPlan(cages[0].strokes.on, mesh.ties.cages[0].level);
    const Q = new Float32Array(P.length), smooth = applyRefined(plan, refined, cages[0].points);
    placeVertices(mesh.ties, null, refined.indices, smooth, smooth, Q, new Float32Array(P.length));
    expect(farthest(P, Q)).toBeLessThanOrEqual(TIE_TOLERANCE);
  });

  test("strokes placed on the cage being built ride along with it", () => {
    const own = baseOf(box({ on: false }));
    expect(tiesAgree(own.base, own.mesh.positions)).toBe(true);
    const lifted = entry(box({ on: false, lift: 3 })).cages, { P } = drawn(own.base, lifted);
    expect(farthest(P, own.mesh.positions)).toBeGreaterThan(1);
  });

  test.each([
    ["a width", { detail: [FOLDS[0], { ...FOLDS[1], width: 1.6 }] }],
    ["a path", { detail: [FOLDS[0], { ...FOLDS[1], path: [[8, -8, 10], [8, 7, 10]] }] }],
    ["`from`", { detail: [FOLDS[0], { ...FOLDS[1], from: [0, 0.1, 1] }] }],
    ["a stroke less", { detail: [FOLDS[0]] }],
    ["no strokes", { detail: [] }],
    ["no `on`", { on: false }],
  ])("a live build of another stroke shape is refused, nothing written: %s", (_n, change) => {
    refuses(base, entry(box(change)).cages);
  });

  test("`on` at other points is refused, and so are strokes on a base that has none", () => {
    const [cage] = cages, on = { ...cage.strokes.on, points: cage.strokes.on.points.map(([x, y, z]) => [x, y, z + 1]) };
    refuses(base, [{ ...cage, strokes: { ...cage.strokes, on } }]);
    refuses(baseOf(box({ detail: [] })).base, cages);
  });

  test("ties that carry no strokes, or a part of them, make no base", () => {
    const [{ stroked, ...bare }] = mesh.ties.cages, withCage = (c) => ({ ...mesh.ties, cages: [c] });
    const broken = [
      bare,
      { ...bare, stroked: { ...stroked, refined: undefined } },
      { ...bare, stroked: { ...stroked, weights: { ...stroked.weights, count: 1 } } },
      { ...bare, stroked: { ...stroked, ease: new Float32Array(3) } },
      { ...bare, level: bare.level + 1, stroked },
    ];
    for (const cage of broken) {
      const other = makeCageBase(cages, withCage(cage), mesh.positions);
      expect(other === null || !tiesAgree(other, mesh.positions)).toBe(true);
    }
    // A smooth cage whose tie says it has strokes.
    const smooth = baseOf(box({ detail: [] }));
    const { key, level, tri, w } = smooth.mesh.ties;
    expect(makeCageBase(smooth.cages, { cages: [{ key, level, stroked }], cage: new Uint8Array(tri.length), tri, w }, smooth.mesh.positions)).toBeNull();
  });

  test("points no plan can take are refused, nothing written", () => {
    const [cage] = cages, n = mesh.positions.length, P = new Float32Array(n).fill(7);
    expect(deformCage(base, [{ ...cage, points: cage.points.map(() => [NaN, 0, 0]) }], P, new Float32Array(n))).toBe(false);
    expect(P.every((x) => x === 7)).toBe(true);
  });
});

test("a body of one stroked cage and one smooth one: each moves by its own", () => {
  const ball = (z) => { const { points, faces } = quadSphere(4, 8); return { points: points.map(([x, y, h]) => [x + 22, y, h + z]), faces }; };
  const mixed = ({ lift, up = 0, depth = 0.4 } = {}) => (kk) =>
    box({ lift, detail: FOLDS.map((f) => ({ ...f, depth })) })(kk).union(kk.subdiv(kk.cage({ mesh: ball(up) })));
  const { mesh, base } = baseOf(mixed());
  expect(mesh.ties.cages.map((c) => !!c.stroked).sort()).toEqual([false, true]);
  expect(tiesAgree(base, mesh.positions)).toBe(true);
  const stroked = mesh.ties.cages.findIndex((c) => c.stroked);
  const moves = (change) => {
    const live = entry(mixed(change)).cages, { P } = drawn(base, live), far = { stroked: 0, smooth: 0 };
    expect(cagePoseValidity(base, live)).toBeNull();
    for (let v = 0; v < P.length / 3; v++) {
      const on = mesh.ties.cage[v] === stroked ? "stroked" : "smooth";
      far[on] = Math.max(far[on], gap(P, mesh.positions, v));
    }
    return far;
  };
  for (const change of [{ lift: 3 }, { depth: 0.8 }]) {
    const far = moves(change);
    expect(far.stroked).toBeGreaterThan(0.3);
    expect(far.smooth).toBeLessThanOrEqual(TIE_TOLERANCE);
  }
  const far = moves({ up: 2 });
  expect(far.stroked).toBeLessThanOrEqual(TIE_TOLERANCE);
  expect(far.smooth).toBeCloseTo(2, 2);
  const both = moves({ up: 2, lift: 3 });
  expect(Math.min(both.stroked, both.smooth)).toBeGreaterThan(1);
});
