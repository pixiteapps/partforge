import { describe, it, expect } from "vitest";
import { createCage, meshSubdiv, MAX_CAGE_FACES } from "../src/framework/geometry/subdiv/index.js";

const st = (at, size) => ({ at, size });
// A straight body along X: 40 wide (Y), 20 tall (Z) in the middle.
const straight = (mirror) => createCage({
  spine: [st([0, 0, 0], [20, 10]), st([30, 0, 0], [40, 20]), st([60, 0, 0], [40, 20]), st([90, 0, 0], [20, 10])],
  ...(mirror ? { mirror } : {}),
});

// Every directed edge once and its reverse once: closed and consistently wound.
function expectClosed(c) {
  const { points, faces } = c.snapshot();
  const directed = new Map();
  for (const f of faces) for (let k = 0; k < 4; k++) {
    const key = `${f[k]}>${f[(k + 1) % 4]}`;
    directed.set(key, (directed.get(key) ?? 0) + 1);
  }
  expect([...directed.values()].every((n) => n === 1)).toBe(true);
  expect([...directed.keys()].every((key) => directed.has(key.split(">").reverse().join(">")))).toBe(true);
  expect(points.length - directed.size / 2 + faces.length).toBe(2);
}
const near = (a, b, tol = 1e-9) => a.every((x, i) => Math.abs(x - b[i]) <= tol);

describe("cage: spine start", () => {
  it("makes one ring of eight faces per span, and four faces on each end", () => {
    const c = straight();
    expect(c.faces().length).toBe(3 * 8 + 8);
    expect(c.faces("seg1:").sort()).toEqual(["+h0", "+h1", "+w0", "+w1", "-h0", "-h1", "-w0", "-w1"].map((n) => `seg1:${n}`));
    expect(c.faces("start:").sort()).toEqual(["start:0", "start:1", "start:2", "start:3"]);
    expect(c.faces("end:").sort()).toEqual(["end:0", "end:1", "end:2", "end:3"]);
    expect(c.faces("seg3:")).toEqual([]);
    expectClosed(c);
  });

  it("faces outward: the ends along the spine, a span's faces away from it", () => {
    const c = straight();
    for (const id of c.faces("end:")) expect(near(c.normal(id), [1, 0, 0])).toBe(true);
    for (const id of c.faces("start:")) expect(near(c.normal(id), [-1, 0, 0])).toBe(true);
    for (const id of c.faces("seg1:")) {
      const n = c.normal(id), m = c.centroid(id);
      expect(n[1] * m[1] + n[2] * m[2]).toBeGreaterThan(0);
    }
  });

  it("names a span's faces by side: width is left of the path, height is up", () => {
    const c = straight();
    for (const n of [0, 1]) {
      expect(c.centroid(`seg1:+w${n}`)[1]).toBeGreaterThan(15);
      expect(c.centroid(`seg1:-w${n}`)[1]).toBeLessThan(-15);
      expect(c.centroid(`seg1:+h${n}`)[2]).toBeGreaterThan(7);
      expect(c.centroid(`seg1:-h${n}`)[2]).toBeLessThan(-7);
    }
    // n = 0 is the face next to the side named first in the pair's rule.
    expect(c.centroid("seg1:+w0")[2]).toBeGreaterThan(0);
    expect(c.centroid("seg1:+h0")[1]).toBeGreaterThan(0);
    expect(c.centroid("seg1:-w0")[2]).toBeGreaterThan(0);
    expect(c.centroid("seg1:-h0")[1]).toBeGreaterThan(0);
    // A flat body: `facing` finds no side face, the names still do.
    const flat = createCage({ spine: [st([0, 0, 0], [60, 8]), st([40, 0, 0], [60, 8])] });
    expect(flat.faces("seg0:", { facing: "+y" })).toEqual([]);
    expect(flat.extrude(flat.faces("seg0:+w"), { by: 5, id: "wing" }).length).toBe(2);
    // A path along -X: up stays up, and left of the path is now -Y.
    const back = createCage({ spine: [st([0, 0, 0], [20, 10]), st([-30, 0, 0], [20, 10])] });
    expect(back.centroid("seg0:+h0")[2]).toBeGreaterThan(0);
    expect(back.centroid("seg0:+w0")[1]).toBeLessThan(0);
  });

  it("finds a side of the body by the way it faces", () => {
    const c = straight();
    const left = c.faces("seg1:", { facing: "+y" });
    expect(left.length).toBe(2);
    for (const id of left) expect(c.centroid(id)[1]).toBeGreaterThan(0);
    expect(c.faces("seg1:", { facing: "+z" }).length).toBe(2);
    // The two faces are one region: a limb grows from them.
    expect(c.extrude(left, { by: 8, scale: 0.6, id: "fin" })).toEqual(["fin:0", "fin:1"]);
    expectClosed(c);
  });

  it("continues the body from an end as one region", () => {
    const c = straight();
    const cap = c.extrude(c.faces("end:"), { by: 10, scale: 0.5, id: "tail" });
    expect(cap.length).toBe(4);
    expect(c.bounds().max[0]).toBeCloseTo(100, 9);
    expectClosed(c);
  });

  it("gives the smooth surface the stated width and height", () => {
    // A long even tube: away from the ends the surface is 40 across and 20 tall.
    const c = createCage({ spine: [0, 30, 60, 90, 120, 150].map((x) => st([x, 0, 0], [40, 20])) });
    const { positions } = meshSubdiv(c.snapshot(), "print");
    let y = 0, z = 0;
    for (let i = 0; i < positions.length; i += 3) {
      if (Math.abs(positions[i] - 75) > 10) continue;
      y = Math.max(y, Math.abs(positions[i + 1]));
      z = Math.max(z, Math.abs(positions[i + 2]));
    }
    expect(2 * y).toBeGreaterThan(39.2);
    expect(2 * y).toBeLessThan(40.4);
    expect(2 * z).toBeGreaterThan(19.6);
    expect(2 * z).toBeLessThan(20.2);
  });

  it("turns each ring to face along the path", () => {
    // Along X, then up: the last ring lies flat (its faces' middles share one Z).
    const c = createCage({ spine: [st([0, 0, 0], [20, 20]), st([30, 0, 0], [20, 20]), st([50, 0, 20], [16, 16]), st([50, 0, 50], [10, 10])] });
    for (const id of c.faces("end:")) {
      expect(near(c.normal(id), [0, 0, 1], 1e-9)).toBe(true);
      expect(c.centroid(id)[2]).toBeCloseTo(50, 9);
    }
    // Width stays across the path (Y) through the bend.
    expect(c.faces("seg2:", { facing: "+y" }).length).toBe(2);
    expectClosed(c);
    expect(() => meshSubdiv(c.snapshot(), "print")).not.toThrow();
  });

  it("carries the frame through a bend past a quarter turn without flipping it", () => {
    // Along +X, then back and across: the path turns a little more than 90° at spine[1].
    const c = createCage({ spine: [st([0, 0, 0], [2, 1]), st([10, 0, 0], [2, 1]), st([-0.1, 10, 0], [2, 1])] });
    // The path stays in the XY plane, so height stays +Z at every ring.
    for (const k of [0, 1]) for (const id of c.faces(`seg${k}:+h`)) expect(c.normal(id)[2]).toBeGreaterThan(0.9);
    expectClosed(c);
    expect(meshSubdiv(c.snapshot(), "print").warnings).toEqual([]);
  });

  it("builds a hairpin and a helix without folding", () => {
    const hairpin = createCage({ spine: [st([0, 0, 0], [2, 1]), st([10, 0, 0], [2, 1]), st([0, 2, 0], [2, 1])] });
    expect(meshSubdiv(hairpin.snapshot(), "print").warnings).toEqual([]);
    const helix = createCage({ spine: Array.from({ length: 12 }, (_, i) => st([20 * Math.cos(i * 0.9), 20 * Math.sin(i * 0.9), i * 6], [6, 4])) });
    expectClosed(helix);
    expect(meshSubdiv(helix.snapshot(), "print").warnings).toEqual([]);
  });

  it("blends a station's size with its neighbours where the size changes", () => {
    const c = createCage({ spine: [0, 30, 60, 90, 120].map((x, i) => st([x, 0, 0], i === 2 ? [4, 4] : [20, 20])) });
    const { positions } = meshSubdiv(c.snapshot(), "print");
    let y = 0;
    for (let i = 0; i < positions.length; i += 3) if (Math.abs(positions[i] - 60) < 0.5) y = Math.max(y, Math.abs(positions[i + 1]));
    expect(2 * y).toBeGreaterThan(8.5);
    expect(2 * y).toBeLessThan(10);
  });

  it("refuses a straight-back turn whatever the two spans' lengths", () => {
    expect(() => createCage({ spine: [st([0, 0, 0], [2, 1]), st([10, 0, 0], [2, 1]), st([-20, 0, 0], [2, 1])] }))
      .toThrow("cage: the spine turns straight back on itself at spine[1]");
  });

  it("holds the mirror plane to a fixed tolerance, far from the origin too", () => {
    expect(() => createCage({ mirror: "xz", spine: [st([0, 1e9, 0], [2, 1]), st([30, 1e9 + 0.5, 0], [2, 1])] }))
      .toThrow(/needs every spine station on one plane of constant y/);
    // A station within the tolerance is put on the plane, so both halves are exact reflections.
    const c = createCage({ mirror: "xz", spine: [st([0, 5, 0], [8, 6]), st([30, 5 + 5e-7, 0], [8, 6])] });
    for (const id of c.faces("seg0:").filter((f) => !f.endsWith("~"))) {
      const a = c.centroid(id), b = c.centroid(`${id}~`);
      expect(b[1]).toBeCloseTo(10 - a[1], 12);
      expect(b[0]).toBeCloseTo(a[0], 12);
    }
  });

  it("starts a path that runs straight up with its width along Y", () => {
    const c = createCage({ spine: [st([0, 0, 0], [30, 10]), st([0, 0, 40], [30, 10])] });
    const b = c.bounds();
    expect(b.max[1] - b.min[1]).toBeGreaterThan(b.max[0] - b.min[0]);
    expectClosed(c);
  });
});

describe("cage: spine start, mirrored", () => {
  it("names the far half after the near half", () => {
    const c = straight("xz");
    const ids = c.faces("seg1:");
    expect(ids.length).toBe(8);
    expect(ids.filter((id) => id.endsWith("~")).length).toBe(4);
    for (const id of ids.filter((x) => !x.endsWith("~"))) {
      expect(c.centroid(id)[1]).toBeGreaterThan(0);
      expect(ids).toContain(`${id}~`);
      const m = c.centroid(id), r = c.centroid(`${id}~`);
      expect(near([m[0], -m[1], m[2]], r)).toBe(true);
    }
    expect(c.faces("end:").filter((id) => !id.endsWith("~")).length).toBe(2);
    // +w is always the positive side, whichever way the path runs.
    expect(ids.filter((id) => !id.endsWith("~")).sort()).toEqual(["seg1:+h0", "seg1:+w0", "seg1:+w1", "seg1:-h0"]);
    const back = createCage({ spine: [st([0, 0, 0], [20, 10]), st([-30, 0, 0], [20, 10])], mirror: "xz" });
    expect(back.centroid("seg0:+w0")[1]).toBeGreaterThan(0);
    expect(back.centroid("seg0:+h0")[2]).toBeGreaterThan(0);
    for (const id of back.faces("end:")) expect(near(back.normal(id), [-1, 0, 0])).toBe(true);
    expectClosed(back);
  });

  it("grows a limb on both sides from one extrude", () => {
    const c = straight("xz");
    const before = c.faces().length;
    const side = c.faces("seg1:", { facing: "+y" }).filter((id) => !id.endsWith("~"));
    c.extrude(side, { by: [0, 10, 0], scale: 0.5, id: "fin" });
    expect(c.faces().length).toBe(before + 2 * (side.length === 2 ? 6 : 4));
    const b = c.bounds();
    expect(b.min[1]).toBeCloseTo(-b.max[1], 9);
    expectClosed(c);
  });

  it("extrudes an end across the plane as one piece", () => {
    const c = straight("xz");
    const pos = c.faces("end:").filter((id) => !id.endsWith("~"));
    c.extrude(pos, { by: 10, scale: 0.6, id: "tail" });
    expectClosed(c);
    expect(c.bounds().max[0]).toBeCloseTo(100, 9);
  });

  it("works for each mirror plane the path lies in", () => {
    const up = createCage({ spine: [st([0, 0, 0], [20, 10]), st([0, 30, 20], [20, 10])], mirror: "yz" });
    expect(up.faces("seg0:").filter((id) => id.endsWith("~")).length).toBe(4);
    const flat = createCage({ spine: [st([0, 0, 5], [20, 10]), st([30, 10, 5], [20, 10])], mirror: "xy" });
    expect(flat.faces("seg0:").filter((id) => id.endsWith("~")).length).toBe(4);
    for (const id of flat.faces("seg0:").filter((x) => !x.endsWith("~"))) expect(flat.centroid(id)[2]).toBeGreaterThan(5);
    expectClosed(up); expectClosed(flat);
  });

  it("refuses a path that leaves the mirror plane", () => {
    expect(() => createCage({ spine: [st([0, 0, 0], [20, 10]), st([30, 4, 0], [20, 10])], mirror: "xz" }))
      .toThrow('cage: mirror "xz" needs every spine station on one plane of constant y; spine[1].at[1] is 4, spine[0].at[1] is 0');
  });
});

describe("cage: spine start, refusals", () => {
  it("names what is wrong with the spine", () => {
    expect(() => createCage({ spine: [st([0, 0, 0], [20, 10])] })).toThrow(/^cage: spine needs at least two stations/);
    expect(() => createCage({ spine: "x" })).toThrow(/^cage: spine needs at least two stations/);
    expect(() => createCage({ spine: [st([0, 0, 0], [20, 10]), { at: [1, 2], size: [3, 3] }] })).toThrow(/^cage: spine\[1\]\.at must be \[x, y, z\]/);
    expect(() => createCage({ spine: [st([0, 0, 0], [20, 10]), st([10, 0, 0], [20, 0])] })).toThrow(/^cage: spine\[1\]\.size must be \[width, height\], two positive/);
    expect(() => createCage({ spine: [st([0, 0, 0], [20, 10]), st([10, 0, 0], 20)] })).toThrow(/^cage: spine\[1\]\.size must be \[width, height\]/);
    expect(() => createCage({ spine: [st([0, 0, 0], [20, 10]), st([0, 0, 0], [20, 10])] })).toThrow(/^cage: spine\[1\] is at the same point as spine\[0\]/);
    expect(() => createCage({ spine: [st([0, 0, 0], [20, 10]), st([10, 0, 0], [20, 10]), st([0, 0, 0], [20, 10])] }))
      .toThrow(/^cage: the spine turns straight back on itself at spine\[1\]/);
  });
  it("takes a box or a spine, never both, and says so when it has neither", () => {
    expect(() => createCage({ box: { size: [1, 1, 1] }, spine: [st([0, 0, 0], [2, 2]), st([5, 0, 0], [2, 2])] }))
      .toThrow(/^cage: give box or spine, not both/);
    expect(() => createCage({})).toThrow(/^cage: createCage needs \{ box: \{ size, center\?, segs\? \} \}, \{ spine: \[\{ at, size \}, …\] \} or \{ mesh: \{ points, faces, ids\?, creases\? \} \}/);
  });
  it("keeps to the face limit", () => {
    const many = Array.from({ length: MAX_CAGE_FACES / 8 + 1 }, (_, i) => st([i * 5, 0, 0], [4, 4]));
    expect(() => createCage({ spine: many })).toThrow(new RegExp(`^cage: .*${MAX_CAGE_FACES}`));
  });
});
