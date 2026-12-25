// scatterPoints and voronoiHoles (src/framework/geometry/flat-patterns.js): the ribs and the
// rim are the promise, so they are measured on the finished curves with profileDistance, not
// read back from the algorithm.
import { beforeAll, describe, expect, test } from "vitest";
import { strFromU8, unzipSync } from "fflate";
import { bootManifoldKernel, handle, measure } from "../src/testing.js";
import { circleProfile, profileArea, profileContains, scatterPoints, sheetPart, starPolygon, voronoiHoles } from "../src/framework/geometry/polygon.js";
import { parseSvg } from "./helpers/svg-subset.js";
import { profileDistance } from "../src/framework/geometry/contour-ops.js";

const rect = (w, h) => [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]];
const plate = { outer: rect(80, 50), holes: [circleProfile(3, [-34, -19]), circleProfile(3, [34, 19])] };
const ell = [[0, 0], [60, 0], [60, 20], [20, 20], [20, 60], [0, 60]];
const lift = (c) => [{ outer: c, holes: [] }];
const contour = (pts) => ({ start: pts[0], segments: [...pts.slice(1), pts[0]].map((to) => ({ to })) });
const outlineRings = (o) => (Array.isArray(o) ? [contour(o)] : o.start ? [o] : [contour(o.outer), ...o.holes]);

// The smallest gap between two holes, and between a hole and any edge of the outline.
function gaps(holes, outline) {
  let rib = Infinity, rim = Infinity;
  const box = holes.map((h) => { const p = [h.start, ...h.segments.flatMap((s) => (s.via ? [s.via, s.to] : [s.to]))]; return [Math.min(...p.map((q) => q[0])), Math.min(...p.map((q) => q[1])), Math.max(...p.map((q) => q[0])), Math.max(...p.map((q) => q[1]))]; });
  for (let i = 0; i < holes.length; i++) {
    for (let j = i + 1; j < holes.length; j++) {
      const a = box[i], b = box[j];
      if (a[0] > b[2] + 4 || b[0] > a[2] + 4 || a[1] > b[3] + 4 || b[1] > a[3] + 4) continue;
      const d = profileDistance(lift(holes[i]), lift(holes[j]));
      rib = Math.min(rib, d.overlap ? -1 : d.distance);
    }
    // Distance to a ring as a boundary: a thin copy of the hole never overlaps it.
    for (const ring of outlineRings(outline)) {
      const pts = [holes[i].start, ...holes[i].segments.flatMap((s) => (s.via ? [s.via, s.to] : [s.to]))];
      const line = []; let from = ring.start;
      for (const s of ring.segments) { line.push([from, s.to, s.via]); from = s.to; }
      for (const p of pts) for (const [a, b, via] of line) {
        if (via) { const c = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]; rim = Math.min(rim, Math.abs(Math.hypot(p[0] - c[0], p[1] - c[1]) - Math.hypot(a[0] - c[0], a[1] - c[1]))); continue; }
        const dx = b[0] - a[0], dy = b[1] - a[1], t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy)));
        rim = Math.min(rim, Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy));
      }
    }
  }
  return { rib, rim };
}

describe("scatterPoints", () => {
  test("is repeatable, and the seed changes it", () => {
    const a = scatterPoints(plate, { spacing: 8, seed: 3 });
    expect(scatterPoints(plate, { spacing: 8, seed: 3 })).toEqual(a);
    expect(scatterPoints(plate, { spacing: 8, seed: 4 })).not.toEqual(a);
    expect(a.length).toBeGreaterThan(50);
    expect(a.every((p) => profileContains(plate, p))).toBe(true);
  });
  test("a wider outline adds points and moves none", () => {
    const small = scatterPoints(rect(60, 40), { spacing: 7 }), big = scatterPoints(rect(90, 40), { spacing: 7 });
    const has = new Set(big.map(String));
    expect(big.length).toBeGreaterThan(small.length);
    expect(small.every((p) => has.has(String(p)))).toBe(true);
  });
  test("randomness 0 is an exact triangular lattice", () => {
    const pts = scatterPoints(rect(60, 60), { spacing: 10, randomness: 0 });
    for (const p of pts) {
      const d = Math.min(...pts.filter((q) => q !== p).map((q) => Math.hypot(p[0] - q[0], p[1] - q[1])));
      expect(d).toBeCloseTo(10, 9);
    }
  });
  test("bad input is refused by name", () => {
    expect(() => scatterPoints(plate, {})).toThrow(/scatterPoints: spacing/);
    expect(() => scatterPoints(plate, { spacing: 5, seed: 1.5 })).toThrow(/seed must be an integer/);
    expect(() => scatterPoints(plate, { spacing: 5, randomness: 2 })).toThrow(/randomness/);
    expect(() => scatterPoints(plate, { spacing: 0.01 })).toThrow(/raise spacing/);
    expect(() => scatterPoints(42, { spacing: 5 })).toThrow(/outline must be/);
  });
});

describe("voronoiHoles", () => {
  const cases = [
    ["a drilled plate", plate, { spacing: 9, rib: 1.6, rim: 3, seed: 1 }],
    ["a concave L", ell, { spacing: 8, rib: 1.2, rim: 2, round: 1.5, seed: 5 }],
    ["a disc", circleProfile(30), { spacing: 8, rib: 1.5, seed: 2 }],
    ["a honeycomb", rect(60, 40), { spacing: 8, rib: 1.2, randomness: 0 }],
    ["fully random", rect(60, 40), { spacing: 6, rib: 0.8, randomness: 1, seed: 9 }],
    ["sharp corners", rect(60, 40), { spacing: 8, rib: 1.2, round: 0 }],
  ];
  test.each(cases)("%s: every rib and rim is at least as wide as asked, and the tightest is exact", (_, outline, opts) => {
    const holes = voronoiHoles(outline, opts), { rib, rim } = gaps(holes, outline);
    expect(holes.length).toBeGreaterThan(10);
    expect(rib).toBeGreaterThan(opts.rib - 1e-3);
    expect(rib).toBeLessThan(opts.rib + 1e-3);
    expect(rim).toBeGreaterThan((opts.rim ?? opts.rib) - 0.012);
    expect(rim).toBeLessThan((opts.rim ?? opts.rib) + 0.012);
  });
  // Found by fuzzing: a notch or a screw hole pinches one cell into pieces, which must keep
  // a rib between them too.
  test.each([
    ["a star's notch", starPolygon(5, 40, 18), { spacing: 9.520985779129429, randomness: 0.7496806852285195, seed: 6464, rib: 1.076141032192922, rim: 3.1982095610342034, round: 1.0712084006849716, minWidth: 1.7412709881278086 }],
    ["a screw hole", { outer: rect(80, 50), holes: [circleProfile(6), circleProfile(2, [-30, 15])] }, { spacing: 13.337739219580657, randomness: 0.5503414410866524, seed: 9115, rib: 2.187569287227266, rim: 3.331047476889122, round: 0.7694672470770157, minWidth: 0 }],
  ])("pieces of a cell pinched by %s stay a rib apart", (_, outline, opts) => {
    expect(gaps(voronoiHoles(outline, opts), outline).rib).toBeGreaterThan(opts.rib - 2e-3);
  });
  test("two seeds divide a rectangle down the middle", () => {
    const holes = voronoiHoles(rect(40, 20), { points: [[-10, 0], [10, 0]], rib: 2, rim: 2, round: 0 });
    expect(holes.map(profileArea).map((a) => Math.round(a * 1e3) / 1e3)).toEqual([272, 272]);   // 17 × 16 each
  });
  test("rounding is an exact arc of the asked radius", () => {
    const [hole] = voronoiHoles(rect(20, 20), { points: [[0, 0]], rib: 1, rim: 2, round: 3 });
    expect(hole.segments.filter((s) => s.via)).toHaveLength(4);
    expect(profileArea(hole)).toBeCloseTo(256 - (4 - Math.PI) * 9, 1);   // profileArea samples the arcs
    for (const [i, s] of hole.segments.entries()) if (s.via) {
      const a = hole.segments.at(i - 1).to, c = [a[0], s.to[1]], d = [s.to[0], a[1]];
      const o = Math.hypot(...c) < Math.hypot(...d) ? c : d;                 // the corner nearer the middle is the centre
      expect(Math.hypot(s.via[0] - o[0], s.via[1] - o[1])).toBeCloseTo(3, 9);
    }
  });
  test("a cell that would surround a screw hole stays solid", () => {
    const o = { outer: rect(20, 20), holes: [circleProfile(1)] };
    expect(voronoiHoles(o, { points: [[3, 3]], rib: 1 })).toEqual([]);
  });
  test("holes narrower than minWidth are left out", () => {
    const opts = { points: [[-8, 0], [-5, 0], [8, 0]], rib: 1, rim: 1, round: 0.2 };
    const all = voronoiHoles(rect(24, 20), { ...opts, minWidth: 0 });
    expect(all).toHaveLength(3);
    expect(voronoiHoles(rect(24, 20), { ...opts, minWidth: 6 }).length).toBeLessThan(3);
  });
  test("an outline with no room gives no holes; repeated seeds count once", () => {
    expect(voronoiHoles(rect(4, 4), { spacing: 3, rib: 3 })).toEqual([]);
    expect(voronoiHoles(rect(20, 20), { points: [[0, 0], [0, 0]], rib: 1 })).toHaveLength(1);
    expect(voronoiHoles(rect(20, 20), { points: [], rib: 1 })).toEqual([]);
  });
  test("bad input is refused by name", () => {
    expect(() => voronoiHoles(plate, { spacing: 8 })).toThrow(/voronoiHoles: rib/);
    expect(() => voronoiHoles(plate, { rib: 1 })).toThrow(/voronoiHoles: spacing/);
    expect(() => voronoiHoles(plate, { rib: 1, spacing: 5, points: [] })).toThrow(/not both/);
    expect(() => voronoiHoles(plate, { rib: 1, spacing: 5, round: -1 })).toThrow(/round/);
    expect(() => voronoiHoles(plate, { rib: 1, points: [[1]] })).toThrow(/points must be/);
  });

  describe("in a kernel", () => {
    let k;
    beforeAll(async () => { k = await bootManifoldKernel(); });
    test("the web extrudes to one watertight piece of the expected volume", () => {
      const holes = voronoiHoles(plate, { spacing: 9, rib: 1.6, rim: 3 });
      const s = k.extrude({ profile: { outer: plate.outer, holes: [...plate.holes, ...holes] }, h: 3 });
      const area = profileArea({ outer: plate.outer, holes: [...plate.holes, ...holes] });
      expect(s.volume() / 3 / area).toBeCloseTo(1, 2);
      // One connected piece with one tunnel per hole: V - E + F = 2 - 2 * holes.
      const P = s.toMesh().positions, ids = new Map(), root = [];           // a triangle soup
      const id = (i) => { const key = [0, 1, 2].map((c) => Math.round(P[i + c] * 1e4)).join(); if (!ids.has(key)) { ids.set(key, root.length); root.push(root.length); } return ids.get(key); };
      const find = (i) => { while (root[i] !== i) i = root[i] = root[root[i]]; return i; };
      for (let i = 0; i < P.length; i += 9) { const [x, y, z] = [id(i), id(i + 3), id(i + 6)]; root[find(y)] = find(x); root[find(z)] = find(x); }
      expect(ids.size - P.length / 18).toBe(2 - 2 * (holes.length + 2));
      expect(new Set(root.map((_, i) => find(i))).size).toBe(1);
    });
    test("on a sheet part, every hole is cut in the laser file and the narrowest web is the rib", async () => {
      const holes = voronoiHoles(rect(60, 40), { spacing: 12, rib: 2, rim: 4 });
      const part = { meta: { title: "Web" }, defaults: {}, views: { all: { label: "All" } },
        parts: { p: sheetPart({ label: "P", views: ["all"], material: "Birch Plywood", thickness: 3, profile: (kk) => kk.shape2d({ outer: rect(60, 40), holes }) }) } };
      expect(measure(k, part, "all").subparts[0].sheet.bridge).toBeCloseTo(2, 1);
      const posts = [];
      await handle(k, part, { type: "export-bundle", jobId: 1, parts: ["p"], view: "all", params: {}, name: "Web", quality: "preview", options: {} }, (m) => posts.push(m));
      expect(posts.find((m) => m.type === "error")).toBeUndefined();
      const svg = parseSvg(strFromU8(unzipSync(new Uint8Array(posts.find((m) => m.type === "download").data))["laser/parts/p.svg"]));
      const inner = svg.groups.find((g) => g.attrs.id === "cut-inner").paths.flatMap((q) => q.subpaths);
      expect(inner).toHaveLength(holes.length);
    });
    test("a Shape2D is refused with what to pass instead", () => {
      expect(() => voronoiHoles(k.shape2d(rect(20, 20)), { spacing: 5, rib: 1 })).toThrow(/not a Shape2D/);
    });
  });
});
