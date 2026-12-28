// k.loftSmooth({ path }), kernel-free: the path curve and frame (loft-path.js), the stations
// smoothLoftRings emits along it, and every refusal.
import { expect, test } from "vitest";
import { smoothLoftRings } from "../src/framework/geometry/loft-smooth.js";
import { resolvePath } from "../src/framework/geometry/loft-path.js";
import { sweepSeedFrame } from "../src/framework/geometry/sweep.js";
import { PATHS, arc } from "./fixtures/path-lofts.js";

const near = (a, b, d = 6) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i], d));
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const round = (radius, at) => ({ sides: 48, radius, ...(at == null ? {} : { at }) });
const two = [round(5), round(5)];

test("points on an arc give that arc, square at both ends", () => {
  for (const steps of [2, 6]) {
    const p = resolvePath(arc(180, 48, steps));
    expect(p.length).toBeCloseTo((180 * 48 * Math.PI) / 180, 2);
    for (let i = 0; i <= 20; i++) {
      const { o } = p.frameAt((p.length * i) / 20);
      expect(Math.hypot(o[0], o[2] + 180)).toBeCloseTo(180, 2);
    }
    const a = (48 * Math.PI) / 180;
    near(p.frameAt(0).n, [1, 0, 0], 4);
    near(p.frameAt(p.length).n, [Math.cos(a), 0, -Math.sin(a)], 4);
  }
});

test("unevenly spaced arc points still give the arc", () => {
  const at = (d) => { const a = (d * Math.PI) / 180; return [50 * Math.sin(a), 0, 50 * Math.cos(a) - 50]; };
  const p = resolvePath([0, 10, 40, 50, 90].map(at));
  for (let i = 0; i <= 30; i++) {
    const { o } = p.frameAt((p.length * i) / 30);
    expect(Math.abs(Math.hypot(o[0], o[2] + 50) - 50)).toBeLessThan(0.1);
  }
});

test("a straight run drawn with two points or more stays straight into a bend", () => {
  const bend = arc(20, 90, 6).map(([x, y, z]) => [x + 100, y, z]);
  const p = resolvePath([[0, 0, 0], [50, 0, 0], ...bend]);
  for (let s = 0; s <= 100; s += 5) expect(Math.abs(p.frameAt(s).o[2])).toBeLessThan(0.05);
});

// How far the curve strays from the straight lines between its points.
const stray = (pts) => {
  const p = resolvePath(pts);
  let worst = 0;
  for (let i = 0; i <= 2000; i++) {
    const { o } = p.frameAt((p.length * i) / 2000);
    let best = Infinity;
    for (let j = 1; j < pts.length; j++) {
      const a = pts[j - 1], d = pts[j].map((v, k) => v - a[k]), v = o.map((x, k) => x - a[k]);
      const t = Math.max(0, Math.min(1, dot(v, d) / dot(d, d)));
      best = Math.min(best, Math.hypot(...v.map((x, k) => x - t * d[k])));
    }
    worst = Math.max(worst, best);
  }
  return worst;
};

test("a short step beside a long run never throws the curve wide", () => {
  const cases = {
    "long to short": [[0, 0, 0], [1000, 0, 0], [1000, 1, 0]],
    "S-bend with a short middle": [[0, 0, 0], [300, 0, 0], [300, 5, 0], [600, 5, 0]],
    "one-span straight into a bend": [[0, 0, 0], ...arc(20, 90, 6).map(([x, y, z]) => [x + 1000, y, z])],
  };
  for (const [name, pts] of Object.entries(cases)) for (const q of [pts, [...pts].reverse()]) {
    const chords = pts.slice(1).map((p, i) => Math.hypot(...p.map((v, k) => v - pts[i][k])));
    expect(stray(q), name).toBeLessThan(Math.min(...chords));
    expect(resolvePath(q).length / chords.reduce((a, b) => a + b, 0), name).toBeLessThan(1.02);
  }
});

test("the path passes through every point it is given", () => {
  const pts = [[0, 0, 0], [10, 5, 8], [30, 0, 12], [35, -20, 30]];
  const p = resolvePath(pts);
  for (const q of pts) {
    let best = Infinity;
    for (let i = 0; i <= 4000; i++) {
      const { o } = p.frameAt((p.length * i) / 4000);
      best = Math.min(best, Math.hypot(o[0] - q[0], o[1] - q[1], o[2] - q[2]));
    }
    expect(best).toBeLessThan(0.02);
  }
});

test("the frame is k.sweep's: orthonormal, right-handed, and it never rolls", () => {
  const { N, B } = sweepSeedFrame([[0, 0, 0], [30, 0, 0]]);
  const p = resolvePath(arc(40, 90, 6));
  near(p.frameAt(0).x, N, 3);
  near(p.frameAt(0).y, B, 3);
  for (let i = 0; i <= 10; i++) {
    const { x, y, n } = p.frameAt((p.length * i) / 10);
    for (const v of [x, y, n]) expect(Math.hypot(...v)).toBeCloseTo(1, 9);
    expect(Math.abs(dot(x, y)) + Math.abs(dot(y, n)) + Math.abs(dot(x, n))).toBeLessThan(1e-9);
    near([x[1] * y[2] - x[2] * y[1], x[2] * y[0] - x[0] * y[2], x[0] * y[1] - x[1] * y[0]], n);
    near(y, B, 6); // a path in one plane keeps the across direction fixed
  }
});

test("sections sit where `at` says, square to the path, evenly spaced without it", () => {
  const path = arc(40, 90, 6), p = resolvePath(path);
  const at = smoothLoftRings([round(5, 0), round(9, 0.25), round(5, 1)], { path });
  const mid = at.find((r) => Math.abs(r.z - p.length / 4) < 1e-9);
  expect(Math.max(...mid.polygon.segments.map(({ to }) => Math.hypot(...to)))).toBeCloseTo(9, 1);
  near(mid.frame.o, p.frameAt(p.length / 4).o);
  const even = smoothLoftRings([round(5), round(9), round(5)], { path });
  expect(even.some((r) => Math.abs(r.z - p.length / 2) < 1e-9)).toBe(true);
});

test("neighbouring stations turn less than the 5 degrees the viewer calls a crease", () => {
  for (const [name, { opts }] of Object.entries(PATHS)) for (const stations of [undefined, 2]) {
    const rings = smoothLoftRings(opts.sections, { ...opts, stations });
    for (let i = 1; i < rings.length; i++)
      expect(dot(rings[i].frame.n, rings[i - 1].frame.n), name).toBeGreaterThan(Math.cos((5 * Math.PI) / 180));
  }
  // one bend among straight runs gets the stations, not the straight
  const bend = [[0, 0, 0], [100, 0, 0], [200, 0, 0], ...arc(15, 90, 6).slice(1).map(([x, y, z]) => [x + 200, y, z])];
  const rings = smoothLoftRings(two, { path: bend });
  for (let i = 1; i < rings.length; i++)
    expect(dot(rings[i].frame.n, rings[i - 1].frame.n)).toBeGreaterThan(Math.cos((5 * Math.PI) / 180));
});

test("a wall end flares in the plane square to the path", () => {
  const rings = smoothLoftRings([round(14, 0), round(7, 0.3), round(6, 1)], { path: arc(60, 90, 6), startTangent: "wall" });
  const reach = (r) => Math.max(...r.polygon.segments.map(({ to }) => Math.hypot(...to)));
  expect(reach(rings[0])).toBeCloseTo(14, 1);
  expect((reach(rings[0]) - reach(rings[1])) / (rings[1].z - rings[0].z)).toBeGreaterThan(5);
});

test.each([
  ["too few points", { path: [[0, 0, 0]] }, "path must be at least 2 points [x,y,z]"],
  ["a bad point", { path: [[0, 0, 0], [1, 2]] }, "path point 1 must be a finite [x,y,z]"],
  ["a repeated point", { path: [[0, 0, 0], [0, 0, 0], [0, 0, 9]] }, "path point 1 repeats the point before it"],
  ["a doubling back", { path: [[0, 0, 0], [0, 0, 30], [0, 0, 10]] }, "path doubles back at point 1"],
  ["a closed path", { path: arc(30, 360, 12) }, "path ends where it starts"],
  ["guides", { path: arc(40, 90, 6), guides: [[[5, 0, 0], [5, 0, 9]]] }, "path and guides do not combine"],
  ["a direction", { path: arc(40, 90, 6), startTangent: [0, 0, 1] }, "the path already sets the direction"],
  ["closed", { path: arc(40, 90, 6), closed: true }, "a path has two ends and does not combine with closed"],
])("refuses %s", (_, opts, message) => {
  expect(() => smoothLoftRings(two, opts)).toThrow(`loftSmooth: ${message}`);
});

test("refuses sections that are not placed along the path", () => {
  const path = arc(40, 90, 6);
  expect(() => smoothLoftRings([{ sides: 9, radius: 5, z: 0 }, round(5)], { path })).toThrow("loftSmooth: section 0 has z, but with a path");
  expect(() => smoothLoftRings([round(5, 0), round(5), round(5, 1)], { path })).toThrow("loftSmooth: give every section an at, or none");
  expect(() => smoothLoftRings([round(5, 0), round(5, 1.2)], { path })).toThrow("loftSmooth: section 1 needs an at from 0");
  expect(() => smoothLoftRings([round(5, 0.5), round(5, 0.5)], { path })).toThrow("loftSmooth: section 1 needs an at above section 0's");
  expect(() => smoothLoftRings([round(5, 0), round(5, 1)], {})).toThrow("loftSmooth: section 0 has at, which needs a path");
});

test("a bend tighter than the section is refused, saying where", () => {
  expect(() => smoothLoftRings([round(12), round(12)], { path: arc(8, 90, 6) }))
    .toThrow(/loftSmooth: the path bends too tightly for the section near \[.*\]: .*radius.* 8\.\d.*reaches 12\.0/);
  // the outline between its points counts too: these points reach 9.24 mm, the curve 9.92
  const oct = { sides: 8, radius: 10, rotate: 22.5 };
  expect(() => smoothLoftRings([oct, oct], { path: arc(9.3, 90, 6), samples: 8 })).toThrow("bends too tightly");
  expect(() => smoothLoftRings([oct, oct], { path: arc(11, 90, 6), samples: 8 })).not.toThrow();
  // an off-centre section folds on the inside of the bend only
  const off = (x) => [0, 1].map((at) => ({ at, polygon: [[x - 2, -2], [x + 2, -2], [x + 2, 2], [x - 2, 2]] }));
  expect(() => smoothLoftRings(off(-14), { path: arc(10, 90, 6) })).toThrow("bends too tightly");
  expect(() => smoothLoftRings(off(14), { path: arc(10, 90, 6) })).not.toThrow();
});
