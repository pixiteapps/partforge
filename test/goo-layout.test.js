// The goo layout helpers in partforge/organic: gooWeb (strands, membranes, junctions
// from anchors down to the ground), gooPuddle (flat lobes and fingers on the ground)
// and gooSkin (goo on a target's surface, with tongues). Pure data, seeded.
import { beforeAll, describe, it, expect } from "vitest";
import Module from "manifold-3d";
import * as organic from "../src/framework/domains/organic/index.js";
import { createManifoldKernel } from "../src/framework/geometry/manifold-backend.js";
import { implicitDistance } from "../src/framework/geometry/polygon.js";

const { gooWeb, gooPuddle, gooSkin, goo, validateImplicit } = organic;

const top = [[-40, 0, 80], [-15, 5, 85], [15, 5, 85], [40, 0, 80]];
const bottom = [[-50, -20, 0], [-20, 25, 0], [20, 25, 0], [50, -20, 0], [0, -30, 0]];
const target = { kind: "sphere", r: 20, at: [0, 0, 40] };
const skinPoints = [[0, 0, 61], [15, 0, 55], [-10, 12, 30]];

// Every node in a tree, through child and children.
const walk = (node, out = []) => {
  out.push(node);
  if (node.child) walk(node.child, out);
  for (const c of node.children ?? []) walk(c, out);
  return out;
};
const allNodes = (nodes) => nodes.flatMap((n) => walk(n));
const valid = (nodes) => expect(() => validateImplicit({ root: { kind: "union", children: nodes } })).not.toThrow();
const skinTongues = (skin) => skin.children[1].children.filter((n) => n.kind === "tube");

describe("gooWeb", () => {
  it("gooWeb is a pure function of its arguments", () => {
    const a = gooWeb(top, bottom, { seed: 5 }), b = gooWeb(top, bottom, { seed: 5 });
    expect(a).toEqual(b);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));   // key order too
    expect(gooWeb(top, bottom, { seed: 6 })).not.toEqual(a);
    // Inputs are not changed, and the result does not share their arrays.
    const t = top.map((p) => [...p]);
    gooWeb(t, bottom, { seed: 5 }).strands[0].points[0][0] = 999;
    expect(t).toEqual(top);
  });

  it("gooWeb reaches every top anchor and the ground", () => {
    for (const seed of [1, 3, 12, 40]) {
      const { strands, junctions } = gooWeb(top, bottom, { seed });
      for (const t of top) expect(strands.some((s) => s.points[0].join() === t.join()), `seed ${seed}: ${t}`).toBe(true);
      expect(strands.some((s) => s.points.at(-1)[2] === 0)).toBe(true);
      // Every strand runs from its higher end to its lower end.
      for (const s of strands) expect(s.points[0][2]).toBeGreaterThan(s.points.at(-1)[2]);
      // Every junction is the lower end of two strands and the upper end of the legs.
      for (const j of junctions) {
        expect(strands.filter((s) => s.points.at(-1).join() === j.join()).length).toBe(2);
        expect(strands.filter((s) => s.points[0].join() === j.join()).length).toBeGreaterThanOrEqual(1);
      }
    }
  });

  it("gooWeb density 0 gives one direct strand per top anchor and no sheets", () => {
    const { strands, sheets, junctions } = gooWeb(top, bottom, { density: 0, seed: 9 });
    expect(strands.length).toBe(4);
    expect(sheets.length).toBe(0);
    expect(junctions.length).toBe(0);
    strands.forEach((s, i) => { expect(s.points[0]).toEqual(top[i]); expect(s.points.at(-1)[2]).toBe(0); });
  });

  it("gooWeb density 1: nearest-neighbour pairs, each with a junction 32–62% of the way down", () => {
    // Nearest neighbours: 0 → 1 and 1 → 0 (26 mm, nearer than 1 → 2 at 30 mm), 2 → 3 and 3 → 2.
    // So the pairs are (0, 1) and (2, 3).
    const { strands, junctions, sheets } = gooWeb(top, bottom, { density: 1, membranes: 0, seed: 2 });
    expect(junctions.length).toBe(2);
    expect(sheets.length).toBe(0);
    // Two strands into each junction, and two legs out of it: eight strands, no direct ones.
    expect(strands.length).toBe(8);
    for (const [j, [a, b]] of junctions.map((j, i) => [j, [[top[0], top[1]], [top[2], top[3]]][i]])) {
      const t = 1 - j[2] / Math.min(a[2], b[2]);
      expect(t).toBeGreaterThanOrEqual(0.32 - 1e-3);
      expect(t).toBeLessThanOrEqual(0.62 + 1e-3);
    }
  });

  it("gooWeb: legs end on the ground at the pair's two nearest bottom points", () => {
    const { strands, junctions } = gooWeb(top, bottom, { density: 1, seed: 2 });
    const legs = strands.filter((s) => junctions.some((j) => s.points[0].join() === j.join()));
    expect(legs.length).toBe(4);
    const feet = new Set(bottom.map((b) => [b[0], b[1], 0].join()));
    for (const l of legs) expect(feet.has(l.points.at(-1).join())).toBe(true);
    // The junction ends carry the waist, not `ends`, so they do not bead.
    for (const s of strands) {
      if (junctions.some((j) => s.points.at(-1).join() === j.join())) expect(s.r.at(-1)).toBe(1.6);
      if (junctions.some((j) => s.points[0].join() === j.join())) expect(s.r[0]).toBe(1.6);
    }
  });

  it("gooWeb membranes 1 puts a sheet on every pair's (a, b, junction)", () => {
    const { sheets, junctions } = gooWeb(top, bottom, { density: 1, membranes: 1, seed: 2 });
    expect(sheets.length).toBeGreaterThanOrEqual(junctions.length);
    for (const s of sheets) { expect(s.kind).toBe("triangle"); expect(s.r).toBe(1.2); }
    expect(sheets[0]).toMatchObject({ a: top[0], b: top[1], c: junctions[0] });
  });

  it("gooWeb with one top anchor gives it a direct strand", () => {
    const { strands, sheets, junctions } = gooWeb([[3, 4, 50]], bottom, { density: 1, membranes: 1 });
    expect(strands.length).toBe(1);
    expect(sheets).toEqual([]);
    expect(junctions).toEqual([]);
    expect(strands[0].points[0]).toEqual([3, 4, 50]);
    expect(strands[0].points.at(-1)).toEqual([20, 25, 0]);   // the nearest bottom point, by ground distance
  });
});

describe("gooPuddle", () => {
  it("gooPuddle uses no ellipsoid and no frame", () => {
    for (const seed of [1, 2, 3]) {
      const nodes = allNodes(gooPuddle(bottom, { seed }));
      for (const n of nodes) { expect(n.kind).not.toBe("ellipsoid"); expect(n).not.toHaveProperty("frame"); }
    }
  });

  // The runners are the capsules whose far end sits on the centroid; the rest are fingers.
  const centroidOf = (pts) => [0, 1].map((d) => pts.reduce((s, p) => s + p[d], 0) / pts.length);
  const isRunner = (n, c) => n.kind === "capsule" && Math.hypot(n.b[0] - c[0], n.b[1] - c[1]) < 1e-3;

  it("a lobe, one or two fingers and one runner per point, and a central lobe", () => {
    const nodes = gooPuddle(bottom, { seed: 4 });
    const c = centroidOf(bottom);
    const lobes = nodes.filter((n) => n.kind === "cylinder");
    const runners = nodes.filter((n) => isRunner(n, c));
    const fingers = nodes.filter((n) => n.kind === "capsule" && !isRunner(n, c));
    expect(lobes.length).toBe(bottom.length + 1);
    expect(runners.length).toBe(bottom.length);
    expect(fingers.length).toBeGreaterThanOrEqual(bottom.length);
    expect(fingers.length).toBeLessThanOrEqual(2 * bottom.length);
    bottom.forEach((q, i) => {
      expect(lobes[i].at).toEqual([q[0], q[1], 0]);
      expect(lobes[i].r).toBeGreaterThanOrEqual(11);
      expect(lobes[i].r).toBeLessThanOrEqual(17);
    });
    // The central lobe is about as big as a foot lobe, not as big as the layout.
    const centre = lobes.at(-1);
    expect(centre.at).toEqual([c[0], c[1], 0]);
    expect(centre.r).toBeGreaterThanOrEqual(11);
    expect(centre.r).toBeLessThanOrEqual(17);
    // Each runner starts inside its foot's lobe and ends inside the central lobe, so the
    // puddle is one piece on the ground: lobes joined by necks.
    runners.forEach((rn, i) => {
      const q = bottom[i];
      expect(Math.hypot(rn.a[0] - q[0], rn.a[1] - q[1])).toBeLessThan(lobes[i].r);
      expect(Math.hypot(rn.b[0] - c[0], rn.b[1] - c[1])).toBeLessThan(centre.r);
      // Sunk: its axis is below the ground, and what shows above it is wider than two
      // 1.2 mm cells all the way along.
      for (const [end, r] of [[rn.a, rn.r[0]], [rn.b, rn.r[1]]]) {
        expect(end[2]).toBeLessThan(0);
        expect(end[2] + r).toBeGreaterThanOrEqual(2.4);
        expect(2 * Math.sqrt(r * r - end[2] * end[2])).toBeGreaterThanOrEqual(2.4);
      }
    });
    // Nothing rises above `height`.
    for (const l of lobes) expect(l.h / 2).toBeLessThanOrEqual(3.6);
    for (const f of [...fingers, ...runners]) for (const [end, r] of [[f.a, f.r[0]], [f.b, f.r[1]]]) expect(end[2] + r).toBeLessThanOrEqual(3.6 + 1e-9);
  });

  it("the central lobe does not grow with the farthest foot", () => {
    const far = [[-150, 0, 0], [150, 0, 0], [0, 120, 0]];
    const lobes = gooPuddle(far, { seed: 2 }).filter((n) => n.kind === "cylinder");
    expect(lobes.at(-1).r).toBeLessThanOrEqual(17);
    const wide = gooPuddle(far, { seed: 2, spread: 1.5 }).filter((n) => n.kind === "cylinder");
    expect(wide.at(-1).r).toBeLessThanOrEqual(17 * 1.5);
  });

  it("gooPuddle with a single point, and spread", () => {
    const one = gooPuddle([[10, 20, 5]]);
    const lobes = one.filter((n) => n.kind === "cylinder");
    expect(lobes.length).toBe(2);
    // One point is its own centroid: no runner, since its lobe already sits on the centre.
    expect(one.filter((n) => isRunner(n, [10, 20])).length).toBe(0);
    expect(lobes[0].at).toEqual([10, 20, 0]);
    expect(lobes[1].at).toEqual([10, 20, 0]);
    const wide = gooPuddle([[10, 20, 5]], { spread: 1.5 }).filter((n) => n.kind === "cylinder");
    expect(wide[0].r).toBeCloseTo(lobes[0].r * 1.5, 1);
    expect(gooPuddle(bottom, { seed: 8 })).toEqual(gooPuddle(bottom, { seed: 8 }));
  });
});

describe("gooSkin", () => {
  const distance = implicitDistance(target);

  it("is an intersect of the grown target with patches", () => {
    const s = gooSkin(target, distance, skinPoints);
    expect(Object.keys(s)).toEqual(["kind", "k", "children"]);
    expect(s.kind).toBe("intersect");
    expect(s.k).toBe(2);
    expect(s.children[0]).toEqual({ kind: "offset", d: 10, child: target });
    const patches = s.children[1].children;
    const spheres = patches.filter((n) => n.kind === "sphere");
    expect(spheres.length).toBe(skinPoints.length);
    spheres.forEach((p, i) => { expect(p.at).toEqual(skinPoints[i]); expect(p.r).toBeGreaterThanOrEqual(8); expect(p.r).toBeLessThanOrEqual(12); });
    const tongues = skinTongues(s);
    expect(tongues.length).toBeGreaterThanOrEqual(2 * skinPoints.length);
    expect(tongues.length).toBeLessThanOrEqual(3 * skinPoints.length);
    for (const t of tongues) {
      const tip = t.r.at(-1);
      expect(tip).toBeGreaterThanOrEqual(3.6);
      expect(tip).toBeLessThanOrEqual(5);
      for (let i = 1; i < t.r.length - 1; i++) expect(t.r[i]).toBeLessThan(t.r[i - 1]);
    }
    // A tongue starts at least 2 mm inside its own patch, so it leaves the patch steeply.
    // Each tongue starts at its patch's point moved onto the surface (within 2 mm of it).
    for (const t of tongues) {
      const gap = (sp) => Math.hypot(...sp.at.map((v, d) => v - t.points[0][d]));
      const patch = spheres.reduce((a, b) => (gap(b) < gap(a) ? b : a));
      expect(gap(patch)).toBeLessThan(2);
      expect(t.r[0]).toBeLessThanOrEqual(patch.r - 2 + 1e-9);
      expect(t.r[0]).toBeGreaterThanOrEqual(Math.min(6, patch.r - 2));
    }
    expect(gooSkin(target, distance, skinPoints, { thickness: 2.5 }).children[0].d).toBe(2.5);
    expect(gooSkin(target, distance, skinPoints, { seed: 3 })).toEqual(gooSkin(target, distance, skinPoints, { seed: 3 }));
  });

  it("gooSkin tongues stay on the surface", () => {
    for (const seed of [1, 2, 3, 4]) {
      for (const t of skinTongues(gooSkin(target, distance, skinPoints, { seed }))) {
        for (const p of t.points) expect(Math.abs(distance(...p))).toBeLessThan(2.5);
        let length = 0;
        for (let i = 1; i < t.points.length; i++) length += Math.hypot(...t.points[i].map((v, d) => v - t.points[i - 1][d]));
        expect(length).toBeLessThanOrEqual(20 * 1.5);   // three chords, each about creep / 3 at most
      }
    }
  });

  it("gooSkin tongues climb on a sphere's side", () => {
    // On the sphere's equator the tangent nearest +z is straight up, give or take the drift.
    const s = gooSkin(target, distance, [[21.5, 0, 40]], { seed: 5 });
    for (const t of skinTongues(s)) expect(t.points.at(-1)[2]).toBeGreaterThan(t.points[0][2]);
  });

  it("gooSkin's tongues from one patch fan out by at most 0.3 rad each side of uphill", () => {
    // The first step leaves at most 0.3 rad from straight up on the equator, so its rise
    // is at least cos(0.3) of its length (the step lands back on the surface, so allow a
    // little for the curvature).
    for (const seed of [1, 2, 3, 4, 5]) {
      for (const t of skinTongues(gooSkin(target, distance, [[21.5, 0, 40]], { seed }))) {
        const step = t.points[1].map((v, d) => v - t.points[0][d]);
        expect(step[2] / Math.hypot(...step)).toBeGreaterThan(Math.cos(0.3) - 0.05);
      }
    }
  });

  it("gooSkin drops a tongue that cannot leave its start, and keeps the patch", () => {
    // On the top of a sphere the tongues set off along +x, give or take the drift, and the
    // distance is not a number past x = 2: every first step fails, so every tongue drops.
    const ball = implicitDistance({ kind: "sphere", r: 20 });
    const cut = (x, y, z) => (x > 2 ? NaN : ball(x, y, z));
    const s = gooSkin({ kind: "sphere", r: 20 }, cut, [[0, 0, 21.5]], { creep: 60 });
    expect(s.children[1].children.map((n) => n.kind)).toEqual(["sphere"]);
    // A distance with no slope: no start on the surface, so no tongues, and the patch stays.
    expect(gooSkin({ kind: "sphere", r: 1 }, () => 5, [[0, 0, 1.5]]).children[1].children.map((n) => n.kind)).toEqual(["sphere"]);
    // The same sphere with a whole distance keeps its tongues.
    expect(skinTongues(gooSkin({ kind: "sphere", r: 20 }, ball, [[0, 0, 21.5]], { creep: 60 })).length).toBeGreaterThanOrEqual(2);
  });
});

it("every layout node validates in a union, with no frame and no ellipsoid", () => {
  const d = implicitDistance(target);
  for (const seed of [1, 7, 23]) {
    const web = gooWeb(top, bottom, { seed, density: 1, membranes: 1 });
    const groups = [web.strands, web.sheets, gooPuddle(bottom, { seed }), gooPuddle([[0, 0, 0]], { seed }), [gooSkin(target, d, skinPoints, { seed })]];
    for (const nodes of groups) {
      valid(nodes);
      for (const n of allNodes(nodes)) { expect(n.kind).not.toBe("ellipsoid"); expect(n).not.toHaveProperty("frame"); }
    }
  }
});

it("too few points throw", () => {
  expect(() => gooWeb([], bottom)).toThrow("gooWeb: top needs at least one point");
  expect(() => gooWeb(top, [])).toThrow("gooWeb: bottom needs at least one point");
  expect(() => gooPuddle([])).toThrow("gooPuddle: points needs at least one point");
  expect(() => gooSkin(target, () => 0, [])).toThrow("gooSkin: points needs at least one point");
});

it("bad input throws with the helper's name", () => {
  const d = implicitDistance(target);
  expect(() => gooWeb([[0, 0, 50], [0, 0, 50]], bottom)).toThrow("gooWeb: two top points are the same");
  expect(() => gooWeb([[0, 0, 50], [1, 0, 50], [0.0002, 0, 50]], bottom)).toThrow("gooWeb: two top points are the same");
  for (const field of ["density", "membranes"]) {
    for (const v of [-0.1, 1.1, NaN, "1"]) expect(() => gooWeb(top, bottom, { [field]: v })).toThrow(`gooWeb: ${field} must be a number from 0 to 1`);
  }
  expect(() => gooWeb(top, bottom, { ends: 0 })).toThrow("gooWeb: ends must be a number > 0");
  expect(() => gooWeb(top, bottom, { waist: -1 })).toThrow("gooWeb: waist must be a number > 0");
  expect(() => gooWeb(top, bottom, { sheet: 0 })).toThrow("gooWeb: sheet must be a number > 0");
  expect(() => gooWeb(top, bottom, { sag: Infinity })).toThrow("gooWeb: sag must be a finite number");
  expect(() => gooWeb(top, bottom, { seed: NaN })).toThrow("gooWeb: seed must be a finite number");
  expect(() => gooWeb([[0, 0]], bottom)).toThrow("gooWeb: top must be an array of [x, y, z] points");
  expect(() => gooWeb(top, [[0, 0, NaN]])).toThrow("gooWeb: bottom must be an array of [x, y, z] points");
  expect(() => gooWeb([[0, 0, 0]], bottom)).toThrow("gooWeb: top points must be above the ground (z > 0)");

  expect(() => gooPuddle("x")).toThrow("gooPuddle: points must be an array of [x, y, z] points");
  expect(() => gooPuddle(bottom, { spread: 0 })).toThrow("gooPuddle: spread must be a number > 0");
  expect(() => gooPuddle(bottom, { height: -1 })).toThrow("gooPuddle: height must be a number > 0");
  expect(() => gooPuddle(bottom, { seed: "1" })).toThrow("gooPuddle: seed must be a finite number");

  expect(() => gooSkin({ kind: "sphere", r: 5, frame: "f" }, d, skinPoints)).toThrow("gooSkin: target must not use a frame");
  expect(() => gooSkin({ kind: "union", children: [{ kind: "offset", d: 1, child: { kind: "sphere", r: 5, frame: "f" } }] }, d, skinPoints))
    .toThrow("gooSkin: target must not use a frame");
  expect(() => gooSkin(null, d, skinPoints)).toThrow("gooSkin: target must be a node");
  expect(() => gooSkin(target, null, skinPoints)).toThrow("gooSkin: distance must be a function");
  expect(() => gooSkin(target, d, [[0, 0]])).toThrow("gooSkin: points must be an array of [x, y, z] points");
  expect(() => gooSkin(target, d, skinPoints, { thickness: 0 })).toThrow("gooSkin: thickness must be a number > 0");
  expect(() => gooSkin(target, d, skinPoints, { creep: -2 })).toThrow("gooSkin: creep must be a number > 0");
  expect(() => gooSkin(target, d, skinPoints, { seed: NaN })).toThrow("gooSkin: seed must be a finite number");
});

describe("geometry", () => {
  let k;
  beforeAll(async () => {
    const wasm = await Module();
    wasm.setup();
    k = createManifoldKernel(wasm, { quality: "preview" });
  });

  it("a whole goo body builds as one watertight piece at three seeds", () => {
    for (const seed of [3, 12, 40]) {
      const web = gooWeb(top, bottom, { seed });
      const body = goo({ melt: [...web.strands, ...gooPuddle(bottom, { seed })], crisp: web.sheets, k: 6 });
      const root = { kind: "intersect", k: 0, children: [body, { kind: "halfspace", normal: [0, 0, -1], offset: 0 }] };
      const s = k.implicit({ preview: 1.2, root });
      const m = s._m;
      expect(m.status(), `seed ${seed}`).toBe("NoError");
      const pieces = m.decompose();
      const count = pieces.length;
      for (const p of pieces) p.delete?.();
      expect(count, `seed ${seed}`).toBe(1);
      expect(s.boundingBox().min[2]).toBeGreaterThanOrEqual(-0.05);   // the mesher's tolerance at a cut
    }
  });
});
