import { describe, expect, it } from "vitest";
import { createCage } from "../src/framework/geometry/subdiv/cage.js";
import { subdivide, subdivPlan, applySubdivPlan } from "../src/framework/geometry/subdiv/surface.js";
import { refinePlan, applyRefined, MAX_REFINE_LEVEL } from "../src/framework/geometry/subdiv/refine.js";
import { resolveParams } from "../src/framework/part-model.js";
import { cage } from "../src/framework/domains/organic/index.js";
import handPart, { cageHand } from "../src/parts/cage-hand.js";
import { quadSphere } from "./helpers/quad-sphere.js";
import { cpuMs } from "./helpers/cpu-pace.js";

const handAt = (params) => cageHand(cage, resolveParams(handPart, params).d).snapshot();
// A closed crease loop round one face, plus an open run with a fading end: the box's
// points then meet zero, one, two and three sharp edges.
const creasedBox = (deg = 0) => {
  const c = createCage({ box: { size: [20, 20, 20], segs: [2, 2, 2] } });
  c.crease("+z:0,0");
  c.crease("+x:0,0");
  const top = c.extrude("+z:1,1", { by: 5 });
  if (deg) c.rotate(top, { axis: "y", deg });
  return c.snapshot();
};
// Two poles of valence n over one ring of 2n points: the top pole joins the even ones, the
// bottom pole the odd ones, so every ring point has valence 3 (n = 3 is a cube). 2n faces.
const twoPoles = (n) => {
  const points = Array.from({ length: 2 * n }, (_, i) => [30 * Math.cos((Math.PI * i) / n), 30 * Math.sin((Math.PI * i) / n), i % 2 ? -3 : 3]);
  points.push([0, 0, 15], [0, 0, -15]);
  const ring = (i) => i % (2 * n), faces = [];
  for (let i = 0; i < 2 * n; i += 2) {
    faces.push([2 * n, i, i + 1, ring(i + 2)]);
    faces.push([2 * n + 1, ring(i + 3), ring(i + 2), i + 1]);
  }
  return { points, faces };
};
const cages = [
  ["sphere", quadSphere(6), 2],
  ["creased box", creasedBox(), 2],
  ["hand", handAt({}), 2],
];

const at = (p, v) => [p[3 * v], p[3 * v + 1], p[3 * v + 2]];
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const ball = (centre, r, edge) => (x, y, z) => (dist([x, y, z], centre) <= r ? edge : Infinity);
const volume = (p, t) => {
  let v = 0;
  for (let i = 0; i < t.length; i += 3) {
    const [a, b, c] = [at(p, t[i]), at(p, t[i + 1]), at(p, t[i + 2])];
    v += a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
  }
  return v / 6;
};
// Directed edges that are repeated or have no opposite. Zero of both: every edge has
// exactly two triangles, running along it in opposite directions.
const badEdges = (t, count) => {
  const seen = new Set();
  let bad = 0;
  for (let i = 0; i < t.length; i++) {
    const key = t[i] * count + t[i % 3 === 2 ? i - 2 : i + 1];
    if (seen.has(key)) bad++;
    seen.add(key);
  }
  for (const key of seen) if (!seen.has((key % count) * count + Math.floor(key / count))) bad++;
  return bad;
};
// The distance from each point of `positions` to the nearest of `cloud`, the largest of them.
const farthestFrom = (cloud, positions, from = 0) => {
  const order = Array.from({ length: cloud.length / 3 }, (_, i) => i).sort((a, b) => cloud[3 * a] - cloud[3 * b]);
  const reach = 1e-6;
  let worst = 0;
  for (let v = from; v < positions.length / 3; v++) {
    const p = at(positions, v);
    let lo = 0, hi = order.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (cloud[3 * order[mid]] < p[0] - reach) lo = mid + 1; else hi = mid; }
    let best = Infinity;
    for (; lo < order.length && cloud[3 * order[lo]] <= p[0] + reach; lo++) best = Math.min(best, dist(p, at(cloud, order[lo])));
    worst = Math.max(worst, best);
  }
  return worst;
};
const typed = (value) => ArrayBuffer.isView(value) && !(value instanceof DataView);

describe("refinePlan", () => {
  it.each(cages)("asked for nothing, gives the %s's plan bit for bit", (_, s, level) => {
    const plan = subdivPlan(s, level), want = applySubdivPlan(plan, s.points);
    const r = refinePlan(plan, s.points, () => Infinity);
    expect(r.scale).toBe(1);
    expect(r.level).toBe(level);
    expect(r.vertexCount).toBe(want.positions.length / 3);
    expect(applyRefined(plan, r, s.points)).toEqual(want.positions);
    for (const key of ["indices", "triFace", "triRegion", "regions", "creasePairs"]) expect(r[key], key).toEqual(want[key]);
  });

  it.each(cages)("meets the wanted edge inside a ball on the %s, closed all over", (_, s, level) => {
    const plan = subdivPlan(s, level), base = applySubdivPlan(plan, s.points);
    // Balls round several of the surface's own points, irregular ones among them.
    for (const v of [0, 7, s.points.length - 1, s.points.length + 5]) {
      const centre = at(base.positions, v);
      const r = refinePlan(plan, s.points, ball(centre, 2, 0.3));
      const p = applyRefined(plan, r, s.points);
      expect(p.length).toBe(3 * r.vertexCount);
      expect(r.triFace.length).toBe(r.indices.length / 3);
      expect(new Set(r.indices).size).toBe(r.vertexCount);
      let longest = 0, inside = 0;
      for (let i = 0; i < r.indices.length; i++) {
        const a = at(p, r.indices[i]), b = at(p, r.indices[i % 3 === 2 ? i - 2 : i + 1]);
        if (dist(a, centre) > 2 || dist(b, centre) > 2) continue;
        inside++;
        longest = Math.max(longest, dist(a, b));
      }
      expect(inside).toBeGreaterThan(300);
      expect(longest).toBeLessThanOrEqual(0.3);
      expect(badEdges(r.indices, r.vertexCount)).toBe(0);
      const smooth = volume(base.positions, base.indices);
      expect(Math.abs(volume(p, r.indices) - smooth)).toBeLessThan(0.01 * smooth);
      // Local: far fewer triangles than refining everywhere would take.
      expect(r.indices.length).toBeLessThan(base.indices.length * 4 ** (r.level - level) / 2);
    }
  });

  it.each(cages)("puts every vertex of the %s where the uniform subdivision has it", (_, s, level) => {
    const plan = subdivPlan(s, level), base = applySubdivPlan(plan, s.points);
    // One quad's worth of edge is halved until level 5 is reached and not passed.
    let edge = 4, r;
    const centre = at(base.positions, 0);
    do r = refinePlan(plan, s.points, ball(centre, 8, edge /= 1.5)); while (r.level < 5);
    expect(r.level).toBe(5);
    const fine = subdivide(s, 5).positions;
    expect(r.vertexCount).toBeGreaterThan(base.positions.length / 3 + 100);
    expect(farthestFrom(fine, applyRefined(plan, r, s.points))).toBeLessThan(1e-9);
  });

  // 1000 is the most a pole can have within the cage's 2,000 faces here.
  it.each([127, 128, 200, 1000])("is exact round poles of valence %i", (n) => {
    const s = twoPoles(n), plan = subdivPlan(s, 1);
    // Shorter edges round the pole until a second step past the plan's level needs its rule.
    let edge = 30, r;
    do { edge /= 1.1; r = refinePlan(plan, s.points, (x, y) => (Math.hypot(x, y) < 6 ? edge : Infinity)); } while (r.level < 3);
    expect(r.level).toBeLessThanOrEqual(5);
    expect(farthestFrom(subdivide(s, r.level).positions, applyRefined(plan, r, s.points))).toBeLessThan(1e-9);
  });

  it("holds the hand's refinement on the exact surface, linearly, at other poses", () => {
    const a = handAt({ thumbCurl: 10 }), b = handAt({ thumbCurl: 45 });
    const plan = subdivPlan(a, 2), base = applySubdivPlan(plan, a.points).positions;
    const r = refinePlan(plan, a.points, ball(at(base, 300), 12, 0.8));
    expect(r.level).toBeLessThanOrEqual(5);
    const A = applyRefined(plan, r, a.points), B = applyRefined(plan, r, b.points);
    const mixed = applyRefined(plan, r, a.points.map((p, i) => p.map((x, k) => 2 * x - b.points[i][k])));
    let worst = 0;
    for (let i = 0; i < A.length; i++) worst = Math.max(worst, Math.abs(mixed[i] - (2 * A[i] - B[i])));
    expect(worst).toBeLessThan(1e-9);
    // The plan is on a's faces, so b's points on those faces are the surface to compare with.
    const fine = subdivide({ ...a, points: b.points }, 5).positions;
    expect(farthestFrom(fine, B)).toBeLessThan(1e-9);
  });

  it("grows a 0.01 mm stroke's edges to fit the hand's preview limit, in time", () => {
    const s = handAt({}), plan = subdivPlan(s, 3);
    for (const wantEdge of [() => 0.0025, ball(at(applySubdivPlan(plan, s.points).positions, 300), 25, 0.0025)]) {
      const t0 = cpuMs();
      const r = refinePlan(plan, s.points, wantEdge, { maxTriangles: 200_000 });
      const ms = cpuMs() - t0;
      expect(ms).toBeLessThan(2000);
      expect(r.indices.length / 3).toBeLessThanOrEqual(200_000);
      expect(r.indices.length / 3).toBeGreaterThan(80_000);   // the limit is used, not fled from
      expect(r.scale).toBeGreaterThan(1);
      expect(badEdges(r.indices, r.vertexCount)).toBe(0);
    }
  });

  it("gives the scale's own mesh: the same as asking for the grown edge outright", () => {
    const s = handAt({}), plan = subdivPlan(s, 2), want = ball(at(applySubdivPlan(plan, s.points).positions, 300), 20, 0.1);
    const r = refinePlan(plan, s.points, want, { maxTriangles: 60_000 });
    expect(r.scale).toBeGreaterThan(1);
    const grown = refinePlan(plan, s.points, (x, y, z) => want(x, y, z) * r.scale);
    expect(grown.scale).toBe(1);
    // The same mesh; the sums behind it may be listed in another order.
    expect(grown.indices).toEqual(r.indices);
    const p = applyRefined(plan, r, s.points), q = applyRefined(plan, grown, s.points);
    expect(p.every((x, i) => Math.abs(x - q[i]) < 1e-9)).toBe(true);
    // One step finer does not fit.
    const finer = refinePlan(plan, s.points, (x, y, z) => want(x, y, z) * (r.scale / 1.25));
    expect(finer.indices.length / 3).toBeGreaterThan(60_000);
  });

  it("stops at the deepest level, and gives up refining when nothing fits", () => {
    const s = creasedBox(), plan = subdivPlan(s, 2);
    const point = at(applySubdivPlan(plan, s.points).positions, 0);
    const deep = refinePlan(plan, s.points, ball(point, 0.05, 1e-6));
    expect(deep.level).toBe(MAX_REFINE_LEVEL);
    expect(deep.scale).toBe(1);
    expect(badEdges(deep.indices, deep.vertexCount)).toBe(0);
    const none = refinePlan(plan, s.points, () => 0.1, { maxTriangles: 10 });
    expect(none.indices).toEqual(plan.indices);
    expect(none.scale).toBeGreaterThan(1);
  });

  it("keeps a creased cage's parts, and its crease on the uniform crease", () => {
    const s = creasedBox(), posed = creasedBox(30), plan = subdivPlan(s, 2);
    const r = refinePlan(plan, s.points, () => 1.2);
    expect(r.level).toBeGreaterThan(3);
    expect(r.level).toBeLessThanOrEqual(5);
    expect(r.regions).toBe(plan.regions);
    expect(r.creasePairs).toEqual(plan.creasePairs);
    expect(r.triRegion.length).toBe(r.triFace.length);
    const partOf = new Map(Array.from(plan.triFace, (f, t) => [f, plan.triRegion[t]]));
    expect(Array.from(r.triRegion)).toEqual(Array.from(r.triFace, (f) => partOf.get(f)));
    // The vertices two parts share are the crease: each on the uniform mesh's crease.
    const crease = (indices, triRegion, positions) => {
      const region = new Map(), out = new Set();
      indices.forEach((v, i) => {
        const g = triRegion[Math.floor(i / 3)];
        if (region.has(v) && region.get(v) !== g) out.add(v);
        region.set(v, g);
      });
      return Float64Array.from([...out].flatMap((v) => at(positions, v)));
    };
    const fine = subdivide({ ...s, points: posed.points }, 5);
    const got = crease(r.indices, r.triRegion, applyRefined(plan, r, posed.points));
    expect(got.length).toBeGreaterThan(3 * 40);
    expect(farthestFrom(crease(fine.indices, fine.triRegion, fine.positions), got)).toBeLessThan(1e-9);
  });

  it("asks for each place once", () => {
    const s = handAt({}), plan = subdivPlan(s, 2), centre = at(applySubdivPlan(plan, s.points).positions, 300);
    const seen = new Set();
    let calls = 0;
    const r = refinePlan(plan, s.points, (x, y, z) => { calls++; seen.add(`${x},${y},${z}`); return dist([x, y, z], centre) < 20 ? 0.05 : Infinity; }, { maxTriangles: 60_000 });
    expect(r.scale).toBeGreaterThan(1);
    expect(seen.size).toBe(calls);
  });

  it("is plain data that survives a post, and the same every time", () => {
    const s = creasedBox(), plan = subdivPlan(s, 2), before = structuredClone(plan);
    const want = ball(at(applySubdivPlan(plan, s.points).positions, 0), 4, 0.2);
    const r = refinePlan(plan, s.points, want);
    expect(refinePlan(plan, s.points, want)).toEqual(r);
    expect(plan).toEqual(before);
    expect(Object.values(r.locals).every(typed)).toBe(true);
    const posted = structuredClone(r);
    expect(posted).toEqual(r);
    const posed = creasedBox(30).points, scratch = {};
    const first = applyRefined(plan, r, posed), again = applyRefined(plan, posted, posed, scratch);
    expect(again).toEqual(first);
    // A reused scratch keeps nothing of the last pose, and is never the answer.
    applyRefined(plan, r, s.points, scratch);
    expect(again).toEqual(first);
    expect(applyRefined(plan, r, posed, scratch)).toEqual(first);
  });

  it("refuses what it cannot use", () => {
    const s = creasedBox(), plan = subdivPlan(s, 2);
    for (const bad of [0, -1, NaN, undefined, "1"]) expect(() => refinePlan(plan, s.points, () => bad)).toThrow(/^subdiv: wantEdge must return/);
    expect(() => refinePlan(plan, s.points, () => 1, { maxTriangles: 0 })).toThrow(/^subdiv: maxTriangles/);
    expect(() => refinePlan(plan, s.points.slice(1), () => 1)).toThrow("subdiv: plan does not match the cage");
    const r = refinePlan(plan, s.points, () => 2);
    expect(() => applyRefined(plan, r, s.points.slice(1))).toThrow("subdiv: plan does not match the cage");
    expect(() => applyRefined(subdivPlan(s, 3), r, s.points)).toThrow("subdiv: the refinement is not of this plan");
  });
});
