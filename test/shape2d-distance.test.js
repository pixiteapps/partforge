import { beforeAll, describe, expect, it } from "vitest";
import { bootManifoldKernel } from "../src/testing.js";
import { circleProfile, pathProfile } from "../src/framework/geometry/polygon.js";
import { profileDistance } from "../src/framework/geometry/contour-ops.js";
import { boundaryDistance } from "../src/framework/geometry/contour-distance.js";
import { lintPart } from "../src/lint.js";

let k;
beforeAll(async () => { k = await bootManifoldKernel(); });

describe("Shape2D.distanceTo", () => {
  const sq = (x, y, w) => k.shape2d([[x, y], [x + w, y], [x + w, y + w], [x, y + w]]);
  it("reads the gap between two squares", () => {
    const r = sq(0, 0, 10).distanceTo(sq(10.3, 2, 5));
    expect(r.distance).toBeCloseTo(0.3, 4);
    expect(r.overlap).toBe(false);
    expect(r.a[0]).toBeCloseTo(10, 4);
    expect(r.b[0]).toBeCloseTo(10.3, 4);
  });
  it("reads the gap between two circles exactly", () => {
    const r = k.shape2d(circleProfile(5)).distanceTo(k.shape2d(circleProfile(2, [8, 0])));
    expect(r.distance).toBeCloseTo(1, 3);
  });
  it("reads two interleaved spiral strokes at their pitch gap", () => {
    const arm = (start) => pathProfile(start).spiralTo([0, 0], { sweep: 300, pitch: 2.4 }).stroke(0.9, { cap: "butt" });
    const r = k.shape2d(arm([3, 0])).distanceTo(k.shape2d(arm([-3, 0])));
    expect(r.distance).toBeGreaterThan(0.28);
    expect(r.distance).toBeLessThan(0.3);
  });
  it("reports overlap", () => {
    const r = sq(0, 0, 10).distanceTo(sq(9, 9, 5));
    expect(r).toMatchObject({ distance: 0, overlap: true });
    expect(sq(0, 0, 10).contains(r.a)).toBe(true);
  });
  it("reads to a hole's edge when one shape sits inside the other's hole", () => {
    const ring = sq(0, 0, 10).cut(sq(2, 2, 6));
    const r = ring.distanceTo(sq(4, 4, 2));
    expect(r.distance).toBeCloseTo(2, 4);
    expect(r.overlap).toBe(false);
  });
  it("refuses an empty shape by name", () => {
    expect(() => sq(0, 0, 1).distanceTo(sq(0, 0, 1).cut(sq(-1, -1, 3)))).toThrow(/Shape2D: distanceTo needs two non-empty shapes/);
  });

  // Beyond the brief's cases.
  it("puts the overlap point inside both shapes", () => {
    const a = sq(0, 0, 10), b = sq(9, 9, 5);
    const r = a.distanceTo(b);
    expect(r.a).toEqual(r.b);
    expect(b.contains(r.a)).toBe(true);
  });
  it("reads shapes that only touch as distance 0 without overlap", () => {
    expect(sq(0, 0, 10).distanceTo(sq(10, 2, 5))).toMatchObject({ distance: 0, overlap: false });
    expect(sq(0, 0, 10).distanceTo(sq(10, 10, 5))).toEqual({ distance: 0, a: [10, 10], b: [10, 10], overlap: false });
  });
  it("reports a shape wholly inside the other (not in a hole) as overlap", () => {
    expect(sq(0, 0, 10).distanceTo(sq(4, 4, 1))).toMatchObject({ distance: 0, overlap: true });
  });
  it("names the closest points on each boundary, and |a - b| is the distance", () => {
    const r = k.shape2d(circleProfile(5)).distanceTo(k.shape2d(circleProfile(2, [8, 6])));
    // Centres 10 apart along [0.8, 0.6]: the gap is 10 - 5 - 2 = 3.
    expect(r.distance).toBeCloseTo(3, 4);
    expect(r.a[0]).toBeCloseTo(4, 4);
    expect(r.a[1]).toBeCloseTo(3, 4);
    expect(r.b[0]).toBeCloseTo(8 - 1.6, 4);
    expect(r.b[1]).toBeCloseTo(6 - 1.2, 4);
    expect(Math.hypot(r.a[0] - r.b[0], r.a[1] - r.b[1])).toBeCloseTo(r.distance, 4);
  });
  it("finds the gap off the arcs' endpoints (a line square to an arc's middle)", () => {
    // Half disc of radius 5 (above y = 0) and a bar whose bottom edge is y = 6.5.
    const half = k.shape2d(pathProfile([5, 0]).arcTo([-5, 0], [0, 5]).close());
    const r = half.distanceTo(sq(-1, 6.5, 2));
    expect(r.distance).toBeCloseTo(1.5, 4);
    expect(r.a[1]).toBeCloseTo(5, 4);
  });
  it("reads two arcs that face each other across their centre line", () => {
    const left = k.shape2d(pathProfile([0, -3]).arcTo([0, 3], [3, 0]).close());   // bulges to +x
    const right = k.shape2d(pathProfile([10, 3]).arcTo([10, -3], [7, 0]).close()); // bulges to -x
    expect(left.distanceTo(right).distance).toBeCloseTo(4, 4);
  });
  it("refines a cubic against a line to 1e-4", () => {
    // A cubic bump whose peak (t = 0.5) is at y = 0.75 * 4 = 3; a bar above at y = 3.5.
    const bump = k.shape2d(pathProfile([0, 0]).cubicTo([10, 0], [2, 4], [8, 4]).close());
    const r = bump.distanceTo(sq(4, 3.5, 2));
    expect(r.distance).toBeCloseTo(0.5, 4);
    expect(r.a[0]).toBeCloseTo(5, 3);
  });
  it("is symmetric", () => {
    const a = k.shape2d(circleProfile(3)), b = sq(4, -1, 2);
    const ab = a.distanceTo(b), ba = b.distanceTo(a);
    expect(ab.distance).toBe(ba.distance);
    expect(ab.a).toEqual(ba.b);
  });
  it("accepts a raw profile as the other shape", () => {
    expect(sq(0, 0, 10).distanceTo([[12, 0], [14, 0], [14, 2], [12, 2]]).distance).toBeCloseTo(2, 4);
  });
  it("rounds to 4 decimals", () => {
    const r = sq(0, 0, 10).distanceTo(sq(10.123456, 0, 1));
    expect(r.distance).toBe(0.1235);
    expect(r.b[0]).toBe(10.1235);
  });
  it("reads two circles that touch at one point as distance 0 without overlap", () => {
    expect(k.shape2d(circleProfile(5)).distanceTo(k.shape2d(circleProfile(5, [10, 0]))))
      .toMatchObject({ distance: 0, overlap: false });
  });
  it("refuses an empty shape on either side", () => {
    const empty = sq(0, 0, 1).cut(sq(-1, -1, 3));
    expect(() => empty.distanceTo(sq(0, 0, 1))).toThrow(/Shape2D: distanceTo needs two non-empty shapes/);
  });
});

describe("profileDistance", () => {
  it("takes region lists and returns unrounded values", () => {
    const A = [{ outer: [[0, 0], [1, 0], [1, 1], [0, 1]], holes: [] }];
    const B = [{ outer: [[1 + 1 / 3, 0], [2, 0], [2, 1], [1 + 1 / 3, 1]], holes: [] }];
    const r = profileDistance(A, B);
    expect(r.distance).toBeCloseTo(1 / 3, 12);
    expect(r.overlap).toBe(false);
  });
});

// Two regular n-gons of radius 10, centres 22 apart: the gap is 2, between the vertices
// [10, 0] and [12, 0].
const ngons = (n) => [0, 22].map((cx) => {
  const pts = [];
  for (let i = 0; i < n; i++) { const t = (2 * Math.PI * i) / n; pts.push([cx + 10 * Math.cos(t), 10 * Math.sin(t)]); }
  return [{ outer: { start: pts[0], segments: [...pts.slice(1), pts[0]].map((p) => ({ to: p })) }, holes: [] }];
});

describe("boundaryDistance on many segments", () => {
  it("reads two 1,000-edge polygons at their gap and names the closest points", () => {
    const [A, B] = ngons(1000);
    const r = boundaryDistance(A, B);
    expect(r.distance).toBeCloseTo(2, 9);
    expect(r.a[0]).toBeCloseTo(10, 9);
    expect(r.b[0]).toBeCloseTo(12, 9);
    expect(profileDistance(A, B).distance).toBeCloseTo(2, 9);
  });
  // The search never lists every pair of segments: it visits a small fraction of the
  // nA x nB pairs, and the queue it keeps stays the size of the shapes, not of the pairs.
  it("visits a small fraction of the segment pairs, in a queue the size of the shapes", () => {
    const [A, B] = ngons(2000);
    const stats = {};
    expect(boundaryDistance(A, B, { stats }).distance).toBeCloseTo(2, 9);
    expect(stats.pairs).toBeGreaterThan(0);
    expect(stats.pairs).toBeLessThan((2000 * 2000) / 1000);
    expect(stats.queuePeak).toBeLessThan(4 * (2000 + 2000));
  });
  // Heap growth across a 2,000 x 2,000 call. Listing every pair (the old search) took about
  // 100 bytes a pair — some 400 MB here; the bound is 40 MB. Read only where the heap can be
  // collected first (node --expose-gc), so it never flakes on garbage left by other tests.
  it.skipIf(typeof globalThis.gc !== "function")("grows the heap by far less than a list of every pair", () => {
    const [A, B] = ngons(2000);
    globalThis.gc();
    const before = process.memoryUsage().heapUsed;
    boundaryDistance(A, B);
    expect(process.memoryUsage().heapUsed - before).toBeLessThan(40e6);
  });
});

describe("distanceTo in the lint probe", () => {
  it("answers a placeholder and counts as a fabricated query", () => {
    const part = {
      meta: { title: "T" },
      defaults: {},
      views: { main: { label: "Main" } },
      parts: {
        body: {
          views: ["main"],
          build: (kk) => {
            const a = kk.shape2d([[0, 0], [1, 0], [1, 1]]);
            const r = a.distanceTo(kk.shape2d([[2, 0], [3, 0], [3, 1]]));
            if (r.distance !== 1 || r.overlap !== false || r.a[0] !== 0 || r.b[0] !== 1) throw new Error("placeholder changed");
            throw new Error("after the query");
          },
        },
      },
    };
    const r = lintPart(part);
    expect(r.errors.map((f) => f.rule)).not.toContain("unknown-solid-op");
    expect(r.errors.map((f) => f.rule)).not.toContain("build-throws");
    const n = r.notes.find((f) => f.rule === "build-throws");
    expect(n.message).toContain("after the query");
    expect(n.message).toContain("distanceTo");
  });
});
