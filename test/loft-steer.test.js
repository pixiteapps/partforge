// Steered loftSmooth (startTangent / endTangent / guides), kernel-free: the ring maths in
// loft-steer.js as smoothLoftRings emits it, and every refusal.
import { expect, test } from "vitest";
import { smoothLoftRings } from "../src/framework/geometry/loft-smooth.js";

const ends = (ring) => ring.polygon.segments.map((s) => s.to);
const reach = (ring) => Math.max(...ends(ring).map((p) => Math.hypot(...p)));
const cone = [{ sides: 48, radius: 14, z: 0 }, { sides: 48, radius: 8, z: 18 }, { sides: 48, radius: 7, z: 50 }];
const tube = [{ sides: 48, radius: 10, z: 0 }, { sides: 48, radius: 10, z: 60 }];
const bow = (x, side = 1) => [[side * 10, 0, 0], [side * x, 0, 30], [side * 10, 0, 60]];

test("a wall start leaves flat, passes through every section and never pinches", () => {
  const rings = smoothLoftRings(cone, { startTangent: "wall" });
  const [a, b] = smoothLoftRings(cone, { startTangent: "wall", stations: 1000 });
  expect((b.z - a.z) / (reach(a) - reach(b))).toBeLessThan(0.01); // tangent to the plane in the limit
  for (const [r, z] of [[14, 0], [8, 18], [7, 50]])
    expect(reach(rings.find((q) => Math.abs(q.z - z) < 1e-9))).toBeCloseTo(r, 1);
  for (let i = 1; i < rings.length; i++) {
    expect(rings[i].z).toBeGreaterThan(rings[i - 1].z);
    expect(reach(rings[i])).toBeLessThan(reach(rings[i - 1]) + 1e-6);
  }
});

test("no two neighbouring bands of a flare bend enough to draw a crease line", () => {
  const P = smoothLoftRings(cone, { startTangent: "wall" }).map((r) => [reach(r), r.z]);
  const a = P.slice(1).map(([x, z], i) => Math.atan2(z - P[i][1], P[i][0] - x));
  for (let i = 1; i < a.length; i++) expect(((a[i] - a[i - 1]) * 180) / Math.PI).toBeLessThan(5);
});

test("a wall end mirrors a wall start, and descending sections behave the same", () => {
  const up = smoothLoftRings(cone, { startTangent: "wall" });
  const flipped = [...cone].reverse().map((s) => ({ ...s, z: 50 - s.z }));
  const down = smoothLoftRings(flipped, { endTangent: "wall" }).reverse();
  const neg = smoothLoftRings(cone.map((s) => ({ ...s, z: -s.z })), { startTangent: "wall" });
  expect(down.length).toBe(up.length);
  up.forEach((r, i) => {
    expect(50 - down[i].z).toBeCloseTo(r.z, 9);
    expect(reach(down[i])).toBeCloseTo(reach(r), 9);
    expect(-neg[i].z).toBeCloseTo(r.z, 9);
  });
});

test("a direction sets the leaving slope at that end alone", () => {
  const rings = smoothLoftRings(cone, { startTangent: [1, 0, 1], stations: 400 });
  const cx = (r) => ends(r).reduce((s, p) => s + p[0], 0) / ends(r).length;
  expect((cx(rings[1]) - cx(rings[0])) / (rings[1].z - rings[0].z)).toBeCloseTo(1, 1);
  const straight = smoothLoftRings(cone, { endTangent: [0, 0, 5], stations: 400 });
  const [p, q] = straight.slice(-2);
  expect(Math.abs(reach(q) - reach(p)) / (q.z - p.z)).toBeLessThan(0.02);
});

test("guides: the surface touches them, and a circle stretches to an ellipse", () => {
  const mid = (o) => smoothLoftRings(tube, o).find((r) => Math.abs(r.z - 30) < 1e-6);
  const both = ends(mid({ guides: [bow(18), bow(18, -1)] }));
  expect(Math.max(...both.map((p) => p[0]))).toBeCloseTo(18, 1);
  expect(Math.max(...both.map((p) => p[1]))).toBeCloseTo(10, 1);
  for (const [x, y] of both) expect((x / 18) ** 2 + (y / 10) ** 2).toBeCloseTo(1, 1);
  const one = ends(mid({ guides: [bow(18)] }));
  expect(Math.max(...one.map((p) => p[0]))).toBeCloseTo(18, 1);
});

test("guides keep every section exact and straight sides straight", () => {
  const sq = [[10, 10], [-10, 10], [-10, -10], [10, -10]];
  const sections = [0, 60].map((z) => ({ polygon: sq, sharp: [0, 1, 2, 3], z }));
  const rings = smoothLoftRings(sections, { guides: [bow(18)] });
  const plain = smoothLoftRings(sections, {});
  ends(rings[0]).forEach((p, i) => p.forEach((v, k) => expect(v).toBeCloseTo(ends(plain[0])[i][k], 9)));
  const mid = ends(rings.find((r) => Math.abs(r.z - 30) < 1e-6));
  const right = mid.filter((p) => p[0] > 17.9 && Math.abs(p[1]) < 9.9);
  expect(right.length).toBeGreaterThan(5);
  for (const p of right) expect(p[0]).toBeCloseTo(18, 1);
});

test("a station stands at every guide point, however few are asked for", () => {
  const guide = [[10, 0, 0], [10, 0, 29], [14, 0, 30], [10, 0, 31], [10, 0, 60]];
  for (const stations of [undefined, 2]) {
    const rings = smoothLoftRings(tube, { guides: [guide], stations });
    for (const [x, , z] of guide) {
      const ring = rings.find((r) => Math.abs(r.z - z) < 1e-6);
      expect(Math.max(...ends(ring).map((p) => p[0]))).toBeCloseTo(x, 1);
    }
  }
});

test("unevenly spaced guide points do not throw the surface past them", () => {
  const widest = (guide) => Math.max(...smoothLoftRings(tube, { guides: [guide] }).flatMap(ends).map((p) => p[0]));
  expect(widest([[10, 0, 0], [14, 0, 7], [10, 0, 60]])).toBeCloseTo(14, 1); // was 18.3
  const flat = smoothLoftRings(tube, { guides: [[[10, 0, 0], [10, 0, 29], [14, 0, 30], [10, 0, 31], [10, 0, 60]]] });
  for (const r of flat.filter((q) => q.z < 29)) expect(Math.max(...ends(r).map((p) => p[0]))).toBeCloseTo(10, 1);
});

test("a guide of many points stays inside the station cap, and one past it is refused", () => {
  const guide = (n) => Array.from({ length: n }, (_, i) => [10 + 3 * Math.sin((Math.PI * i) / (n - 1)), 0, (60 * i) / (n - 1)]);
  for (const o of [{}, { stations: 1024 }, { stations: 2 }]) {
    const rings = smoothLoftRings(tube, { guides: [guide(400)], samples: 16, ...o });
    expect(rings.length).toBeGreaterThanOrEqual(400);
    expect(rings.length).toBeLessThanOrEqual(1024);
  }
  expect(() => smoothLoftRings(tube, { guides: [guide(1100)] })).toThrow("loftSmooth: the guides need 1100 stations");
});

test("a guide drawn on a large section's true outline is accepted", () => {
  const a = 0.05, on = (z) => [100 * Math.cos(a), 100 * Math.sin(a), z];
  const circle = { start: [100, 0], segments: [{ to: [-100, 0], via: [0, 100] }, { to: [100, 0], via: [0, -100] }] };
  const sections = [0, 60].map((z) => ({ polygon: circle, z }));
  expect(() => smoothLoftRings(sections, { guides: [[on(0), on(60)]] })).not.toThrow();
});

test("a wall end that would undercut warns", () => {
  const said = [];
  smoothLoftRings([{ sides: 24, radius: 6, z: 0 }, { sides: 24, radius: 8, z: 18 }], { startTangent: "wall", warn: (m) => said.push(m) });
  expect(said).toEqual([expect.stringContaining('startTangent "wall" spreads outward onto section 0, but section 1 reaches past it')]);
});

test("refusals", () => {
  const no = (sections, o, msg) => expect(() => smoothLoftRings(sections, o)).toThrow(msg);
  no(cone, { startTangent: "flat" }, 'loftSmooth: startTangent must be "wall" or a direction [dx, dy, dz]');
  no(cone, { endTangent: [0, 0, -1] }, "loftSmooth: endTangent must point from the first section toward the last");
  no(cone, { startTangent: [1, 0, 0] }, "its z must be positive");
  no(cone, { startTangent: "wall", stations: "controls" }, 'cannot combine with stations:"controls"');
  no(cone, { closed: true, startTangent: "wall" }, "loftSmooth: a closed loop has no ends");
  no(tube, { guides: [bow(18)], startTangent: "wall" }, "loftSmooth: guides already set how the surface leaves each end");
  no([cone[0], cone[2], cone[1]], { startTangent: "wall" }, "loftSmooth: startTangent/endTangent need sections whose z runs one way");
  no(tube, { guides: [] }, "loftSmooth: guides must be a non-empty array of curves");
  no(tube, { guides: [[[10, 0]]] }, "loftSmooth: guide 0 must be at least 2 points [x,y,z]");
  no(tube, { guides: [[[10, 0, 0], [12, 0, 0], [10, 0, 60]]] }, "loftSmooth: guide 0 must run the same way as the sections");
  no(tube, { guides: [[[10, 0, 0], [10, 0, 40]]] }, "loftSmooth: guide 0 must span every section, z 0 to 60");
  no(tube, { guides: [[[13, 0, 0], [10, 0, 60]]] }, "loftSmooth: guide 0 must touch every section, but passes 3.00 mm from section 0");
  no(tube, { guides: [bow(18), bow(18)] }, "loftSmooth: two guides meet at z");
});
