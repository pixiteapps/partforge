// A cage base over several cages (src/framework/skin/cage-deform.js; docs/superpowers/specs/
// 2026-12-27-multi-cage-drag-design.md, "3. The probe and the viewer"): each cage of the ties
// is matched to its own probe snapshot, and a deform re-poses every vertex on its own cage.
// The meshes, the ties and the probe entries are real.
import { createHash } from "node:crypto";
import { beforeAll, describe, expect, test } from "vitest";
import { bootManifoldKernel } from "../src/testing.js";
import { probePoses } from "../src/framework/pose-probe.js";
import { probeSubPartPose } from "../src/framework/pose-probe-core.js";
import { applySubdivPlan, subdivPlan, topologyKey } from "../src/framework/geometry/subdiv/surface.js";
import { MAX_TIED_CAGES, TIE_TOLERANCE } from "../src/framework/geometry/subdiv/ties.js";
import {
  cagePosableEntry, oneCagePosableEntry, tiesFitCages, makeCageBase, tiesAgree, cagePoseValidity, deformCage, restCrosses,
} from "../src/framework/skin/cage-deform.js";
import { resolveParams } from "../src/framework/part-model.js";
import twoCage from "./fixtures/two-cage.js";
import crossedPart from "./fixtures/two-cage-crossed.js";
import { quadSphere } from "./helpers/quad-sphere.js";

let k;
beforeAll(async () => { k = await bootManifoldKernel({ quality: "preview" }); }, 120_000);

const deliver = (build) => {
  k.beginSubPart("x");
  try { return build(k).toMesh({ quality: "preview", ties: true }); }
  finally { k.endSubPart(); k.cleanup?.(); }
};
// A build delivered with its ties, beside the snapshots the probe takes of it.
const both = (build) => ({
  mesh: deliver(build),
  cages: probeSubPartPose({ build }, { view: "v", p: {}, d: {} }, { scope: "build" }).cages,
});
const ball = (n, r, [x, y, z] = [0, 0, 0]) => {
  const { points, faces } = quadSphere(n, r);
  return { points: points.map((p) => [p[0] + x, p[1] + y, p[2] + z]), faces };
};
const smooth = (kk, mesh) => kk.subdiv(kk.cage({ mesh }));
const shift = (snap, [x, y, z]) => ({ ...snap, points: snap.points.map((p) => [p[0] + x, p[1] + y, p[2] + z]) });
const arrays = (n) => [new Float32Array(n), new Float32Array(n)];
const gap = (P, Q, v) => Math.hypot(P[3 * v] - Q[3 * v], P[3 * v + 1] - Q[3 * v + 1], P[3 * v + 2] - Q[3 * v + 2]);

const middle = (s) => s.points.reduce((m, p) => m.map((x, a) => x + p[a] / s.points.length), [0, 0, 0]);
// A cage with one point pushed far out through the opposite side.
const crossed = (s) => {
  const mid = middle(s);
  return { ...s, points: s.points.map((p, i) => (i === 0 ? p.map((x, a) => mid[a] - 10 * (x - mid[a])) : p)) };
};
// Every normal has unit length and points out of its own cage (each is a ball, or one
// stretched a little, so out is within about 37° of away from its middle). `middles` by tie index.
function expectOutward(P, N, cage, middles) {
  let least = Infinity, unit = 0;
  for (let v = 0; v < cage.length; v++) {
    const d = middles[cage[v]].map((m, a) => P[3 * v + a] - m), nv = [N[3 * v], N[3 * v + 1], N[3 * v + 2]];
    least = Math.min(least, (d[0] * nv[0] + d[1] * nv[1] + d[2] * nv[2]) / Math.hypot(...d));
    unit = Math.max(unit, Math.abs(Math.hypot(...nv) - 1));
  }
  expect(unit, "worst length error").toBeLessThan(1e-5);
  expect(least, "least cosine between a normal and outward").toBeGreaterThan(0.8);
}

// The distance from p to triangle abc (Ericson, Real-Time Collision Detection 5.1.5).
function triDistance(p, a, b, c) {
  const sub = (u, v) => u.map((x, i) => x - v[i]), dot = (u, v) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
  const at = (v, w) => a.map((x, i) => x + v * (b[i] - x) + w * (c[i] - x));
  const to = (q) => Math.hypot(...sub(p, q));
  const ab = sub(b, a), ac = sub(c, a), ap = sub(p, a), bp = sub(p, b), cp = sub(p, c);
  const d1 = dot(ab, ap), d2 = dot(ac, ap), d3 = dot(ab, bp), d4 = dot(ac, bp), d5 = dot(ab, cp), d6 = dot(ac, cp);
  if (d1 <= 0 && d2 <= 0) return to(a);
  if (d3 >= 0 && d4 <= d3) return to(b);
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) return to(at(d1 / (d1 - d3), 0));
  if (d6 >= 0 && d5 <= d6) return to(c);
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) return to(at(0, d2 / (d2 - d6)));
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) { const w = (d4 - d3) / (d4 - d3 + d5 - d6); return to(at(1 - w, w)); }
  return to(at(vb / (va + vb + vc), vc / (va + vb + vc)));
}

describe("the two-cage fixture", () => {
  const entryAt = (params) => probePoses(twoCage, "v", { ...twoCage.defaults, ...params }, { scope: "build" }).get("body");
  let mesh, base, n, big;
  beforeAll(() => {
    const { p, d } = resolveParams(twoCage, {});
    mesh = deliver((kk) => twoCage.parts.body.build(kk, p, d));
    n = mesh.positions.length;
    base = makeCageBase(entryAt({}).cages, mesh.ties, mesh.positions);
    // The big ball's index in the ties, found by its key.
    big = mesh.ties.cages.findIndex((c) => c.key === topologyKey(entryAt({}).cages[0]));
  });

  test("the entry rule: one cage to MAX_TIED_CAGES, and the preview's own rule asks for one", () => {
    const e = entryAt({});
    expect(cagePosableEntry(e)).toBe(true);
    expect(oneCagePosableEntry(e)).toBe(false);
    expect(oneCagePosableEntry({ ...e, cages: e.cages.slice(0, 1) })).toBe(true);
    expect(cagePosableEntry({ ...e, cages: [] })).toBe(false);
    expect(cagePosableEntry({ ...e, cages: new Array(MAX_TIED_CAGES + 1).fill(e.cages[0]) })).toBe(false);
    expect(cagePosableEntry({ ...e, shapeHash: undefined })).toBe(false);
  });

  test("a base is made, each cage with its own snapshot, and its ties agree", () => {
    expect(base).toBeTruthy();
    const { cages } = entryAt({});
    expect(base.cages).toHaveLength(2);
    base.cages.forEach((c, j) => {
      expect(c.source).toBe(j === big ? 0 : 1);
      expect(c.snapshot.points).toEqual(cages[c.source].points);
      expect(base.pointCounts[j]).toBe(cages[c.source].points.length);
    });
    expect(tiesAgree(base, mesh.positions)).toBe(true);
    const off = mesh.positions.slice(); off[0] += 0.01;
    expect(tiesAgree(base, off)).toBe(false);
  });

  test("tiesFitCages: the same keys in any order, and no others", () => {
    const [a, b] = entryAt({}).cages;
    expect(tiesFitCages([a, b], mesh.ties)).toBe(true);
    expect(tiesFitCages([b, a], mesh.ties)).toBe(true);
    for (const list of [[a], [a, a], [a, b, b], [], null]) expect(tiesFitCages(list, mesh.ties)).toBe(false);
    expect(tiesFitCages(entryAt({ extra: true }).cages, mesh.ties)).toBe(false);
    expect(tiesFitCages([a, b], { ...mesh.ties, cage: mesh.ties.cage.slice(1) })).toBe(false);
  });

  test("ties naming a triangle or a cage that is not there make no base", () => {
    const { cages } = entryAt({});
    const tri = mesh.ties.tri.slice(); tri[5] = 1e9;
    expect(makeCageBase(cages, { ...mesh.ties, tri }, mesh.positions)).toBeNull();
    const cage = mesh.ties.cage.slice(); cage[5] = 2;
    expect(makeCageBase(cages, { ...mesh.ties, cage }, mesh.positions)).toBeNull();
  });

  test("at the base's own params the delivered positions come back", () => {
    const [P, N] = arrays(n);
    expect(deformCage(base, entryAt({}).cages, P, N)).toBe(true);
    let worst = 0;
    for (let v = 0; v < n / 3; v++) worst = Math.max(worst, gap(P, mesh.positions, v));
    expect(worst).toBeLessThanOrEqual(TIE_TOLERANCE);
    for (let v = 0; v < n / 3; v++) expect(Math.abs(Math.hypot(N[3 * v], N[3 * v + 1], N[3 * v + 2]) - 1)).toBeLessThan(1e-5);
  });

  test.each([
    ["tall 1.2 moves the big ball alone", { tall: 1.2 }, true],
    ["out 5 moves the small ball alone", { out: 5 }, false],
  ])("%s, every vertex on its own cage's smooth surface", (_n, params, bigMoves) => {
    const live = entryAt(params).cages, rest = entryAt({}).cages;
    const [P, N] = arrays(n);
    expect(cagePoseValidity(base, live)).toBeNull();
    expect(deformCage(base, live, P, N)).toBe(true);
    // The surfaces, by tie index, from plans made here and not the base's own.
    const surfaces = mesh.ties.cages.map(({ level }, j) => {
      const i = j === big ? 0 : 1, plan = subdivPlan(rest[i], level);
      return { P: applySubdivPlan(plan, live[i].points).positions, I: plan.indices };
    });
    const moved = { true: 0, false: 0 };
    let worst = 0;
    for (let v = 0; v < n / 3; v++) {
      const j = mesh.ties.cage[v], s = surfaces[j], isBig = j === big;
      const [a, b, c] = [0, 1, 2].map((i) => { const o = 3 * s.I[3 * mesh.ties.tri[v] + i]; return [s.P[o], s.P[o + 1], s.P[o + 2]]; });
      worst = Math.max(worst, triDistance([P[3 * v], P[3 * v + 1], P[3 * v + 2]], a, b, c));
      moved[isBig] = Math.max(moved[isBig], gap(P, mesh.positions, v));
    }
    expect(worst, "farthest from its own surface (mm)").toBeLessThan(0.05);
    expect(moved[bigMoves], "the cage that moved").toBeGreaterThan(3);
    expect(moved[!bigMoves], "the cage that did not").toBeLessThanOrEqual(TIE_TOLERANCE);
  });

  test.each([["the base's own pose", {}], ["a moved pose", { tall: 1.2, out: 5 }]])("the normals point out of each vertex's own cage: %s", (_n, params) => {
    const live = entryAt(params).cages;
    const [P, N] = arrays(n);
    expect(deformCage(base, live, P, N)).toBe(true);
    expectOutward(P, N, mesh.ties.cage, base.cages.map((_c, j) => middle(live[j === big ? 0 : 1])));
  });

  test("Review Focus: a live cage with other faces is refused, nothing written", () => {
    const { cages } = entryAt({ tall: 1.2, extra: true });
    const [P, N] = [new Float32Array(n).fill(7), new Float32Array(n).fill(7)];
    const [a, b] = entryAt({ tall: 1.2 }).cages;
    // The wrong faces on the second cage only, a cage missing, one too many, or swapped.
    for (const live of [cages, [a], [a, b, b], [b, a], null]) {
      expect(cagePoseValidity(base, live)).toBeUndefined();
      expect(deformCage(base, live, P, N)).toBe(false);
    }
    // Points no plan can take, on the second cage only.
    expect(deformCage(base, [a, { ...b, points: b.points.map(() => [NaN, 0, 0]) }], P, N)).toBe(false);
    expect(P.every((x) => x === 7) && N.every((x) => x === 7)).toBe(true);
  });

  test("a pose that puts either cage through itself is refused", () => {
    const { cages } = entryAt({});
    for (const i of [0, 1]) {
      const live = cages.map((s, j) => (j === i ? crossed(s) : s));
      expect(cagePoseValidity(base, live)?.message).toMatch(/^subdiv: /);
    }
  });
});

describe("two cages with different keys, tied in the reverse of the probe's order", () => {
  // Manifold orders runs by id, and a label() gives its run a newer one: the big ball is last.
  let mesh, cages, base, n;
  beforeAll(() => {
    ({ mesh, cages } = both((kk) => smooth(kk, ball(6, 30)).label("head").union(smooth(kk, ball(4, 10, [28, 0, 0])))));
    base = makeCageBase(cages, mesh.ties, mesh.positions);
    n = mesh.positions.length;
  });

  test("the order is reversed, and the base knows it", () => {
    expect(mesh.ties.cages.map((c) => c.key)).toEqual([topologyKey(cages[1]), topologyKey(cages[0])]);
    expect(mesh.ties.cages[0].key).not.toBe(mesh.ties.cages[1].key);
    expect(base.cages.map((c) => c.source)).toEqual([1, 0]);
  });

  test.each([0, 1])("moving the cage at source %i alone is valid, and moves its vertices alone", (i) => {
    const live = cages.map((s, j) => (j === i ? shift(s, [0, 0, 3]) : s));
    expect(cagePoseValidity(base, live)).toBeNull();
    const [P, N] = arrays(n);
    expect(deformCage(base, live, P, N)).toBe(true);
    for (let v = 0; v < n / 3; v++) {
      const dz = P[3 * v + 2] - mesh.positions[3 * v + 2];
      expect(Math.abs(dz - (mesh.ties.cage[v] === 1 - i ? 3 : 0))).toBeLessThan(TIE_TOLERANCE);
    }
    expectOutward(P, N, mesh.ties.cage, [middle(live[1]), middle(live[0])]);
  });

  test.each([0, 1])("pushing the cage at source %i alone through itself is refused, for that reason", (i) => {
    const live = cages.map((s, j) => (j === i ? crossed(s) : s));
    // Not "plan does not match the cage", which is what the wrong cage's points would say.
    expect(cagePoseValidity(base, live)?.message).toMatch(/passes through itself|has no volume/);
  });

  test.each([0, 1])("other faces on the cage at source %i alone are refused, nothing written", (i) => {
    const other = probeSubPartPose({ build: (kk) => smooth(kk, ball(5, 10)) }, { view: "v", p: {}, d: {} }, { scope: "build" }).cages[0];
    const live = cages.map((s, j) => (j === i ? other : s));
    const [P, N] = [new Float32Array(n).fill(7), new Float32Array(n).fill(7)];
    expect(cagePoseValidity(base, live)).toBeUndefined();
    expect(deformCage(base, live, P, N)).toBe(false);
    expect(P.every((x) => x === 7) && N.every((x) => x === 7)).toBe(true);
  });
});

describe("Review Focus: two cages with one topology key", () => {
  const at = [ball(5, 12), ball(5, 12, [18, 0, 0])];
  const pair = (kk) => smooth(kk, at[0]).union(smooth(kk, at[1]));

  test("each takes the snapshot its vertices lie on, in either order", () => {
    const { mesh, cages } = both(pair);
    expect(mesh.ties.cages[0].key).toBe(mesh.ties.cages[1].key);
    const n = mesh.positions.length;
    for (const list of [cages, [...cages].reverse()]) {
      const base = makeCageBase(list, mesh.ties, mesh.positions);
      expect(base).toBeTruthy();
      expect(tiesAgree(base, mesh.positions)).toBe(true);
      // Move the ball at x = 18 alone: only the vertices on it move.
      const far = list.findIndex((s) => Math.max(...s.points.map((p) => p[0])) > 20);
      const [P, N] = arrays(n);
      expect(deformCage(base, list.map((s, i) => (i === far ? shift(s, [0, 0, 4]) : s)), P, N)).toBe(true);
      for (let v = 0; v < n / 3; v++) {
        const x = mesh.positions[3 * v], onFar = base.cages[mesh.ties.cage[v]].source === far;
        if (x > 12.1) expect(onFar).toBe(true);
        if (x < 5.9) expect(onFar).toBe(false);
        expect(Math.abs(P[3 * v + 2] - mesh.positions[3 * v + 2] - (onFar ? 4 : 0))).toBeLessThan(TIE_TOLERANCE);
      }
    }
  });

  test("a label that reorders the runs changes no match", () => {
    const { mesh, cages } = both((kk) => smooth(kk, at[0]).label("first").union(smooth(kk, at[1])));
    const base = makeCageBase(cages, mesh.ties, mesh.positions);
    expect(base.cages.map((c) => c.source)).toEqual([1, 0]);
    expect(tiesAgree(base, mesh.positions)).toBe(true);
  });

  test("no base when a cage's vertices lie on neither snapshot, or on both", () => {
    const { mesh, cages } = both(pair);
    expect(makeCageBase([cages[0], shift(cages[1], [1, 0, 0])], mesh.ties, mesh.positions)).toBeNull();
    // Two snapshots in one place: nothing says which one a slider would move.
    expect(makeCageBase([cages[0], cages[0]], mesh.ties, mesh.positions)).toBeNull();
    expect(makeCageBase(cages, mesh.ties)).toBeNull();
  });
});

test("two cages alike in every point are one cage to the backend: no base", () => {
  const { mesh, cages } = both((kk) => smooth(kk, ball(5, 12)).union(smooth(kk, ball(5, 12))));
  expect(cages).toHaveLength(2);
  expect(mesh.ties.key).toBe(topologyKey(cages[0]));   // one cage's ties
  expect(tiesFitCages(cages, mesh.ties)).toBe(false);
  expect(makeCageBase(cages, mesh.ties, mesh.positions)).toBeNull();
  // The same with a third cage beside them: two cages tied, three snapshots.
  const three = both((kk) => kk.union([ball(5, 12), ball(5, 12), ball(4, 6, [14, 0, 0])].map((m) => smooth(kk, m))));
  expect([three.mesh.ties.cages.length, three.cages.length]).toEqual([2, 3]);
  expect(makeCageBase(three.cages, three.mesh.ties, three.mesh.positions)).toBeNull();
});

test("a cage cut away whole: the other one is drawn, whatever the lost one does", () => {
  const { mesh, cages } = both((kk) => smooth(kk, ball(5, 12)).union(smooth(kk, ball(5, 12, [40, 0, 0])))
    .cut(kk.box({ min: [20, -50, -50], max: [90, 50, 50] })));
  const base = makeCageBase(cages, mesh.ties, mesh.positions);
  expect(mesh.ties.cages).toHaveLength(2);
  expect(new Set(mesh.ties.cage).size).toBe(1);
  expect(tiesAgree(base, mesh.positions)).toBe(true);
  const [P, N] = arrays(mesh.positions.length);
  expect(deformCage(base, [shift(cages[0], [0, 0, 4]), cages[1]], P, N)).toBe(true);
  for (let v = 0; v < P.length / 3; v++) expect(Math.abs(P[3 * v + 2] - mesh.positions[3 * v + 2] - 4)).toBeLessThan(TIE_TOLERANCE);
});

test("a cage wholly inside another has no vertices: it takes the snapshot left over, and is still checked", () => {
  // The same faces, so the buried one must not take the outer one's snapshot.
  const outer = ball(5, 20), inner = ball(5, 6);
  const { mesh, cages } = both((kk) => smooth(kk, inner).union(smooth(kk, outer)));
  expect(mesh.ties.cages).toHaveLength(2);
  expect(new Set(mesh.ties.cage).size).toBe(1);
  const drawn = mesh.ties.cage[0], base = makeCageBase(cages, mesh.ties, mesh.positions);
  expect(base.cages[drawn].source).toBe(1);
  expect(base.cages[1 - drawn].source).toBe(0);
  expect(tiesAgree(base, mesh.positions)).toBe(true);
  const n = mesh.positions.length, [P, N] = arrays(n);
  // Moving the buried cage alone draws the outer one where it was.
  expect(deformCage(base, [shift(cages[0], [3, 0, 0]), cages[1]], P, N)).toBe(true);
  for (let v = 0; v < n / 3; v++) expect(gap(P, mesh.positions, v)).toBeLessThanOrEqual(TIE_TOLERANCE);
  const other = probeSubPartPose({ build: (kk) => smooth(kk, ball(4, 6)) }, { view: "v", p: {}, d: {} }, { scope: "build" }).cages[0];
  expect(cagePoseValidity(base, [other, cages[1]])).toBeUndefined();
  expect(deformCage(base, [other, cages[1]], P, N)).toBe(false);
});

test("one cage: the arrays a deform wrote before a base could hold several", () => {
  // Digests recorded from the one-cage code (commit f2928798).
  const digest = (a) => createHash("sha256").update(new Uint8Array(a.buffer)).digest("hex").slice(0, 16);
  const tall = (s) => { const { points, faces } = quadSphere(6, 30); return { points: points.map(([x, y, z]) => [x, y, z * s]), faces }; };
  const { mesh, cages } = both((kk) => smooth(kk, tall(1)).cut(kk.box({ min: [-200, -200, -200], max: [200, 200, -20] })));
  const base = makeCageBase(cages, mesh.ties, mesh.positions);
  const [P, N] = arrays(mesh.positions.length);
  expect(deformCage(base, [k.cage({ mesh: tall(1.25) }).snapshot()], P, N)).toBe(true);
  expect([P.length, digest(P), digest(N)]).toEqual([14814, "0db31e2e53cb3c1d", "fdcda40aeca60b6c"]);
});

// The backend re-stamps a labelled body's runs and keeps their ties, so the probe keeps the
// cage space: the delivery becomes a base whose rest pose is the delivered mesh.
describe("a labelled body", () => {
  const cut = (kk) => kk.box({ min: [-200, -200, -200], max: [200, 200, -5] });
  const A = () => ball(6, 30), B = () => ball(4, 10, [28, 0, 0]);
  test.each([
    ["one cage", 1, (kk) => smooth(kk, A()).cut(cut(kk)).label("Head")],
    ["the two-cage fixture", 2, (kk) => twoCage.parts.body.build(kk, twoCage.defaults).label("Head")],
    ["one body of the two, before the union", 2, (kk) => kk.union([smooth(kk, A()).label("Head"), smooth(kk, B())]).cut(cut(kk))],
    ["both bodies, and the union", 2, (kk) => kk.union([smooth(kk, A()).label("Head"), smooth(kk, B()).label("Ear")]).cut(cut(kk)).label("All")],
  ])("%s: a base from a real delivery, re-posed to the delivered positions", (_n, count, build) => {
    const mesh = deliver(build);
    expect(mesh.ties?.cages?.length ?? 1).toBe(count);
    const entry = probeSubPartPose({ build }, { view: "v", p: {}, d: {} }, { scope: "build" });
    expect(cagePosableEntry(entry)).toBe(true);
    const base = makeCageBase(entry.cages, mesh.ties, mesh.positions);
    expect(tiesAgree(base, mesh.positions)).toBe(true);
    const [P, N] = arrays(mesh.positions.length);
    expect(deformCage(base, entry.cages, P, N)).toBe(true);
    let worst = 0;
    for (let v = 0; v < P.length / 3; v++) worst = Math.max(worst, gap(P, mesh.positions, v));
    expect(worst).toBeLessThanOrEqual(TIE_TOLERANCE);
  });

  test("a body moved, then labelled: no ties, and no base", () => {
    const build = (kk) => kk.union([smooth(kk, A()).translate([1, 0, 0]).label("Head"), smooth(kk, B())]);
    expect(deliver(build).ties).toBeUndefined();
    expect(probeSubPartPose({ build }, { view: "v", p: {}, d: {} }, { scope: "build" }).cagePosable).toBe(false);
  });
});

// A cage that already passes through itself where the drag began is no news at the next pose.
describe("cagePoseValidity({ excuseRest: true })", () => {
  const entryAt = (params) => probePoses(crossedPart, "v", { ...crossedPart.defaults, ...params }, { scope: "build" }).get("body");
  const baseAt = (params) => {
    const mesh = deliver((kk) => crossedPart.parts.body.build(kk, { ...crossedPart.defaults, ...params }));
    return makeCageBase(entryAt(params).cages, mesh.ties, mesh.positions);
  };
  const excused = (base, params) => cagePoseValidity(base, entryAt(params).cages, { excuseRest: true });

  test("excuses only the cage that crosses at the base pose, and only when asked", () => {
    const base = baseAt({});
    expect(cagePoseValidity(base, entryAt({ tall: 1.2 }).cages)?.message).toMatch(/passes through itself/);
    expect(excused(base, { tall: 1.2 })).toBeNull();
    expect(excused(base, { poke: 0 })).toBeNull();
    expect(excused(base, { fold: 1 })?.message).toMatch(/passes through itself/);
    expect(restCrosses(base)).toBe(true);
  });

  test("a base that is valid at rest excuses nothing", () => {
    const base = baseAt({ poke: 0 });
    expect(excused(base, { tall: 1.2, poke: 0 })).toBeNull();
    expect(excused(base, { poke: 1 })?.message).toMatch(/passes through itself/);
    expect(restCrosses(base)).toBe(false);
  });

  test("the base pose is checked once per base, and not at all while every move passes", () => {
    const base = baseAt({});
    let reads = 0;   // the base's own points are read for this check alone
    for (const c of base.cages) {
      const { points } = c.snapshot;
      Object.defineProperty(c.snapshot, "points", { get: () => { reads++; return points; } });
    }
    excused(base, { poke: 0 });
    expect(reads).toBe(0);
    for (const tall of [1.1, 1.2, 1.3]) expect(excused(base, { tall })).toBeNull();
    expect(reads).toBe(1);
  });
});
