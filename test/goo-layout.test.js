// The goo layout helpers in partforge/organic: gooWeb (strands, membranes, junctions
// from anchors down to the ground) and gooPuddle (flat lobes and fingers on the ground).
// Pure data, seeded.
import { createHash } from "node:crypto";
import { beforeAll, describe, it, expect } from "vitest";
import Module from "manifold-3d";
import * as organic from "../src/framework/domains/organic/index.js";
import { createManifoldKernel } from "../src/framework/geometry/manifold-backend.js";

const { gooWeb, gooPuddle, goo, validateImplicit } = organic;

const top = [[-40, 0, 80], [-15, 5, 85], [15, 5, 85], [40, 0, 80]];
const bottom = [[-50, -20, 0], [-20, 25, 0], [20, 25, 0], [50, -20, 0], [0, -30, 0]];

// Every node in a tree, through child and children.
const walk = (node, out = []) => {
  out.push(node);
  if (node.child) walk(node.child, out);
  for (const c of node.children ?? []) walk(c, out);
  return out;
};
const allNodes = (nodes) => nodes.flatMap((n) => walk(n));
const valid = (nodes) => expect(() => validateImplicit({ root: { kind: "union", children: nodes } })).not.toThrow();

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
      // Every junction is on exactly two strands: both pass through it, or (one bottom
      // point) one passes through and one stops there.
      for (const j of junctions) {
        expect(strands.filter((s) => s.points.some((q) => q.join() === j.join())).length).toBe(2);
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
    // Each anchor runs on through its pair's junction to the ground: four strands, no direct ones.
    expect(strands.length).toBe(4);
    for (const [j, [a, b]] of junctions.map((j, i) => [j, [[top[0], top[1]], [top[2], top[3]]][i]])) {
      const t = 1 - j[2] / Math.min(a[2], b[2]);
      expect(t).toBeGreaterThanOrEqual(0.32 - 1e-3);
      expect(t).toBeLessThanOrEqual(0.62 + 1e-3);
    }
  });

  it("gooWeb: each anchor runs through the junction to its own bottom point, as one tube", () => {
    const { strands, junctions } = gooWeb(top, bottom, { density: 1, seed: 2 });
    const feet = new Set(bottom.map((b) => [b[0], b[1], 0].join()));
    const unitOf = (u, v) => { const d = v.map((x, i) => x - u[i]), l = Math.hypot(...d); return d.map((x) => x / l); };
    const dot = (u, v) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
    for (const j of junctions) {
      const through = strands.filter((s) => s.points.some((q) => q.join() === j.join()));
      expect(through.length).toBe(2);
      // Two different feet, each the end of one tube.
      const ends = through.map((s) => s.points.at(-1).join());
      for (const e of ends) expect(feet.has(e)).toBe(true);
      expect(ends[0]).not.toBe(ends[1]);
      const tangents = through.map((s) => {
        const i = s.points.findIndex((q) => q.join() === j.join());
        expect(i).toBe(8);                          // eight steps down to it, eight on to the ground
        expect(s.points.length).toBe(17);
        const before = unitOf(s.points[i - 1], s.points[i]), after = unitOf(s.points[i], s.points[i + 1]);
        expect(dot(before, after)).toBeGreaterThan(0.95);   // no kink at the junction
        return after;
      });
      // One taper along the whole tube: the radius falls to a single neck and rises from
      // it, so there is no swelling or pinch at the junction.
      for (const s of through) {
        const n = s.r.indexOf(Math.min(...s.r));
        for (let i = 1; i <= n; i++) expect(s.r[i]).toBeLessThanOrEqual(s.r[i - 1]);
        for (let i = n + 1; i < s.r.length; i++) expect(s.r[i]).toBeGreaterThanOrEqual(s.r[i - 1]);
      }
      // The two strands leave the junction side by side.
      expect(dot(tangents[0], tangents[1])).toBeGreaterThan(0.95);
    }
  });

  it("gooWeb membranes 1 puts a sheet on every pair's (a, b, junction)", () => {
    const { sheets, junctions } = gooWeb(top, bottom, { density: 1, membranes: 1, seed: 2 });
    expect(sheets.length).toBeGreaterThanOrEqual(junctions.length);
    for (const s of sheets) { expect(s.kind).toBe("triangle"); expect(s.r).toBe(1.2); }
    expect(sheets[0]).toMatchObject({ a: top[0], b: top[1], c: junctions[0] });
  });

  it("gooWeb with one bottom point: the strand that stops at a junction is no wider there than the tube it joins", () => {
    let stops = 0, narrowed = 0;
    for (const seed of [1, 2, 3, 5, 8, 12, 21, 40]) {
      const { strands, junctions } = gooWeb(top, [[0, -10, 0]], { density: 1, membranes: 0, seed });
      for (const j of junctions) {
        const on = strands.filter((s) => s.points.some((q) => q.join() === j.join()));
        const through = on.find((s) => s.points.at(-1).join() !== j.join());
        const stop = on.find((s) => s.points.at(-1).join() === j.join());
        expect(through && stop, `seed ${seed}`).toBeTruthy();
        const atJ = through.r[through.points.findIndex((q) => q.join() === j.join())];
        expect(stop.r.at(-1), `seed ${seed}`).toBeLessThanOrEqual(atJ);
        // Its narrowest point is its end at the junction: it necks no further than it ends.
        expect(Math.min(...stop.r)).toBe(stop.r.at(-1));
        stops++;
        if (stop.r.at(-1) === atJ) narrowed++;
      }
    }
    expect(stops).toBeGreaterThanOrEqual(8);
    expect(narrowed).toBeGreaterThan(0);   // the cap took effect for some seeds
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

describe("gooWeb: branches", () => {
  // Nine anchors over seven feet, as the slime stand has: enough strands side by side
  // that every seed here gives branches.
  const bTop = [[-58, -30, 70], [58, -30, 70], [-34, -10, 80], [34, -10, 80], [-14, 0, 85], [14, 0, 85], [0, -20, 90], [-22, 20, 80], [24, 22, 80]];
  const bBottom = [[-55, 0, 0], [-35, 35, 0], [0, 42, 0], [35, 35, 0], [55, 0, 0], [30, -30, 0], [-30, -30, 0]];
  const seeds = [1, 2, 3, 4, 5];
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  const has = (s, q) => s.points.some((p) => p[0] === q[0] && p[1] === q[1] && p[2] === q[2]);
  // The strands through a point (two at a fork's junction).
  const hostsOf = (strands, q) => strands.flatMap((s, n) => (has(s, q) ? [n] : []));
  // The branch's two hosts: a strand through its start and a different one through its end.
  const hostOf = (strands, tube) => {
    for (const i of hostsOf(strands, tube.points[0])) for (const j of hostsOf(strands, tube.points.at(-1))) if (i !== j) return [i, j];
    return [-1, -1];
  };

  it("branches 0 (the default) changes nothing and gives branches: []", () => {
    for (const seed of seeds) {
      const off = gooWeb(bTop, bBottom, { seed }), zero = gooWeb(bTop, bBottom, { seed, branches: 0 });
      expect(zero).toEqual(off);
      expect(JSON.stringify(zero)).toBe(JSON.stringify(off));
      expect(Object.keys(zero)).toEqual(["strands", "sheets", "junctions", "branches"]);
      expect(zero.branches).toEqual([]);
    }
  });

  it("asking for branches moves no strand, sheet or junction", () => {
    for (const seed of seeds) {
      const off = gooWeb(bTop, bBottom, { seed, density: 1 }), on = gooWeb(bTop, bBottom, { seed, density: 1, branches: 16 });
      expect(on.branches.length, `seed ${seed}`).toBeGreaterThan(0);
      for (const key of ["strands", "sheets", "junctions"]) expect(on[key], `${key}, seed ${seed}`).toEqual(off[key]);
    }
  });

  it("is deterministic, and makes no more branches than asked", () => {
    for (const seed of seeds) {
      const a = gooWeb(bTop, bBottom, { seed, density: 1, branches: 10 }), b = gooWeb(bTop, bBottom, { seed, density: 1, branches: 10 });
      expect(JSON.stringify(a)).toBe(JSON.stringify(b));
      for (const n of [1, 4, 16]) expect(gooWeb(bTop, bBottom, { seed, density: 1, branches: n }).branches.length).toBeLessThanOrEqual(n);
    }
    expect(gooWeb(bTop, bBottom, { seed: 1, density: 1, branches: 4 }).branches.length).toBe(4);
  });

  it("each branch runs from a point on one strand to a lower point on another, within the reach limit", () => {
    let count = 0;
    for (const seed of seeds) {
      const { strands, branches } = gooWeb(bTop, bBottom, { seed, density: 1, membranes: 0.8, branches: 16 });
      const mids = [];
      for (const { tube, sheets } of branches) {
        count++;
        expect(tube.kind).toBe("tube");
        expect(tube.points.length).toBe(15);
        expect(tube.r.length).toBe(15);
        const start = tube.points[0], end = tube.points.at(-1);
        // On the centre lines of two different strands, exactly at one of their points.
        const [i, j] = hostOf(strands, tube);
        expect(i).toBeGreaterThanOrEqual(0);
        expect(j).toBeGreaterThanOrEqual(0);
        expect(j).not.toBe(i);
        // Not A's first point, nor one of its last three.
        const ia = strands[i].points.findIndex((p) => dist(p, start) === 0);
        expect(ia).toBeGreaterThanOrEqual(1);
        expect(ia).toBeLessThan(strands[i].points.length - 3);
        // The gap to B's nearest point is 9 to 28 mm; the chord at most 45 mm; it drops ≥ 4 mm.
        const gap = Math.min(...strands[j].points.map((q) => dist(q, start)));
        expect(gap).toBeGreaterThanOrEqual(9);
        expect(gap).toBeLessThanOrEqual(28);
        expect(dist(start, end)).toBeLessThanOrEqual(45);
        expect(end[2]).toBeLessThanOrEqual(start[2] - 4);
        // Its middle is above z = 6, and 16 mm from every other branch's middle.
        const mid = tube.points[7];
        expect(mid[2]).toBeGreaterThanOrEqual(6);
        for (const m of mids) expect(dist(m, mid)).toBeGreaterThanOrEqual(16);
        mids.push(mid);
        // Not level anywhere: the drop is ≥ 0.35 × the chord, and every segment falls ≥ 0.28 × its length.
        expect(start[2] - end[2]).toBeGreaterThanOrEqual(0.35 * dist(start, end));
        for (let n = 1; n < 15; n++) {
          expect(tube.points[n - 1][2] - tube.points[n][2]).toBeGreaterThanOrEqual(0.28 * dist(tube.points[n - 1], tube.points[n]) - 1e-9);
        }
        // Tangent to each host where it leaves and lands (the first and last segments run
        // along the host's direction there).
        const ib = strands[j].points.findIndex((p) => dist(p, end) === 0);
        const dir = (a, b) => { const v = b.map((x, d) => x - a[d]), l = Math.hypot(...v); return v.map((x) => x / l); };
        const cos = (u, v) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
        expect(cos(dir(tube.points[0], tube.points[1]), dir(strands[i].points[ia - 1], strands[i].points[ia + 1]))).toBeGreaterThan(0.9);
        expect(cos(dir(tube.points[13], tube.points[14]), dir(strands[j].points[ib - 1], strands[j].points[ib + 1]))).toBeGreaterThan(0.9);
        // Thinnest in the middle, never thinner than 0.6 × waist (3 mm); each end is 0.85 of
        // its host's radius there, or the neck where that is wider.
        expect(Math.min(...tube.r)).toBe(tube.r[7]);
        expect(tube.r[7]).toBeGreaterThanOrEqual(1.8 - 0.01);
        expect(tube.r[7]).toBeLessThanOrEqual(2.7 + 0.01);
        expect(tube.r[0]).toBeCloseTo(Math.max(tube.r[7], 0.85 * strands[i].r[ia]), 1);
        expect(tube.r[14]).toBeCloseTo(Math.max(tube.r[7], 0.85 * strands[j].r[ib]), 1);
        expect(sheets.length).toBeLessThanOrEqual(2);
        for (const s of sheets) expect(s.kind).toBe("triangle");
        valid([tube, ...sheets]);
      }
    }
    expect(count).toBeGreaterThan(30);
  });

  it("no two branches share a pair of strands more than twice, and none passes within 5 mm of a third strand or through it", () => {
    const segDist = (p, a, b) => {
      const ab = a.map((v, d) => b[d] - v), l2 = ab[0] ** 2 + ab[1] ** 2 + ab[2] ** 2;
      const t = l2 > 0 ? Math.min(1, Math.max(0, ab.reduce((s, v, d) => s + v * (p[d] - a[d]), 0) / l2)) : 0;
      return dist(p, a.map((v, d) => v + ab[d] * t));
    };
    for (const seed of seeds) {
      const { strands, branches } = gooWeb(bTop, bBottom, { seed, density: 1, branches: 16 });
      const pairs = new Map();
      for (const { tube } of branches) {
        const [i, j] = hostOf(strands, tube);
        // It never lands on its own start strand (two strands of a fork share the junction).
        expect(has(strands[i], tube.points.at(-1))).toBe(false);
        const key = `${Math.min(i, j)},${Math.max(i, j)}`;
        pairs.set(key, (pairs.get(key) ?? 0) + 1);
        strands.forEach((S, s) => {
          if (s === i || s === j) return;
          for (const q of tube.points) {
            for (let n = 1; n < S.points.length; n++) {
              const d = segDist(q, S.points[n - 1], S.points[n]);
              expect(d).toBeGreaterThanOrEqual(5);
              expect(d).toBeGreaterThanOrEqual(Math.max(S.r[n - 1], S.r[n]));
            }
          }
        });
      }
      for (const n of pairs.values()) expect(n).toBeLessThanOrEqual(2);
    }
  });

  it("droop 0 (the default) is the old output exactly; droop is deterministic and moves nothing but branches", () => {
    for (const seed of seeds) {
      const off = gooWeb(bTop, bBottom, { seed, density: 1, branches: 16 });
      expect(JSON.stringify(gooWeb(bTop, bBottom, { seed, density: 1, branches: 16, droop: 0 }))).toBe(JSON.stringify(off));
      for (const droop of [0.25, 0.5]) {
        const a = gooWeb(bTop, bBottom, { seed, density: 1, branches: 16, droop });
        expect(JSON.stringify(gooWeb(bTop, bBottom, { seed, density: 1, branches: 16, droop }))).toBe(JSON.stringify(a));
        for (const key of ["strands", "sheets", "junctions"]) expect(a[key]).toEqual(off[key]);
        // A sag never removes a branch, and droop has its own generator: the same branches,
        // ends, radii and film inputs (corners on the host, thickness) at every droop.
        expect(a.branches.length).toBe(off.branches.length);
        a.branches.forEach((b, k) => {
          const o = off.branches[k];
          expect(b.tube.points[0]).toEqual(o.tube.points[0]); expect(b.tube.points.at(-1)).toEqual(o.tube.points.at(-1));
          expect(b.tube.r).toEqual(o.tube.r);
          expect(b.sheets.map((f) => [f.a, f.b, f.r])).toEqual(o.sheets.map((f) => [f.a, f.b, f.r]));
        });
      }
    }
  });

  // Distance from a point to strand S's surface, by segment (as gooWeb judges it).
  const segDist = (p, a, b) => {
    const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], L = ab[0] ** 2 + ab[1] ** 2 + ab[2] ** 2;
    const t = L === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * ab[0] + (p[1] - a[1]) * ab[1] + (p[2] - a[2]) * ab[2]) / L));
    return dist(p, [a[0] + ab[0] * t, a[1] + ab[1] * t, a[2] + ab[2] * t]);
  };
  const surface = (p, S) => Math.min(...S.points.slice(1).map((q, n) => segDist(p, S.points[n], q) - Math.max(S.r[n], S.r[n + 1])));

  it("a drooped branch hangs a belly below its chord: one direction square to the chord, pointing down, by bend · sin²; ends and tangents kept; rules 15 to 17 hold", () => {
    for (const droop of [0.25, 0.5]) {
      let sagged = 0, unreduced = 0, straight = 0;
      for (const seed of seeds) {
        const { strands, branches } = gooWeb(bTop, bBottom, { seed, density: 1, branches: 16, droop });
        const flat = gooWeb(bTop, bBottom, { seed, density: 1, branches: 16 }).branches;
        branches.forEach(({ tube, sheets }, k) => {
          const p = flat[k].tube.points, q = tube.points;
          expect(q[0]).toEqual(p[0]); expect(q[14]).toEqual(p[14]);
          const off = q.map((v, n) => [v[0] - p[n][0], v[1] - p[n][1], v[2] - p[n][2]]);
          const bend = Math.hypot(...off[7]);
          if (bend < 0.002) { straight++; return; }
          sagged++;
          const chord = dist(p[0], p[14]), c = p[14].map((x, m) => (x - p[0][m]) / chord), u = off[7].map((x) => x / bend);
          // The direction: square to the chord, in the vertical plane through it, pointing down.
          expect(Math.abs(u[0] * c[0] + u[1] * c[1] + u[2] * c[2])).toBeLessThan(0.002);
          expect(Math.abs(c[0] * u[1] - c[1] * u[0])).toBeLessThan(0.002);
          expect(u[2]).toBeLessThan(0);
          // Every point moves bend · sin²(πt) along it (+ rounding), so the ends keep their tangents.
          off.forEach((o, n) => {
            const want = bend * Math.sin((Math.PI * n) / 14) ** 2;
            for (let m = 0; m < 3; m++) expect(Math.abs(o[m] - u[m] * want)).toBeLessThan(0.003);
          });
          // The visible bend: the farthest any point moves off the unsagged path is the bend.
          expect(Math.max(...off.map((o) => Math.hypot(...o)))).toBeCloseTo(bend, 2);
          // d = droop × chord × 0.6..1, halved at most three times.
          const f = bend / (droop * chord);
          expect(f).toBeLessThanOrEqual(1.001);
          expect([1, 2, 4, 8].some((h) => f * h >= 0.6 - 0.002 && f * h <= 1.001)).toBe(true);
          if (f >= 0.6 - 0.002) unreduced++;
          // Rule 15: nothing the sag lowers is under the floor.
          q.forEach((v, n) => { if (v[2] < p[n][2]) expect(v[2]).toBeGreaterThanOrEqual(6); });
          // Rules 16 and 17: clear of every third strand; the belly clear of its hosts.
          const [i, j] = hostOf(strands, tube);
          strands.forEach((S, s) => {
            if (s === i || s === j) {
              for (let n = 3; n <= 11; n++) {
                const need = tube.r[n] + 1;
                if (surface(p[n], S) >= need) expect(surface(q[n], S)).toBeGreaterThanOrEqual(need - 0.003);
              }
              return;
            }
            for (const v of q) expect(surface(v, S)).toBeGreaterThanOrEqual(0);
            // Rule 16: at least 5 mm from the third strand's centre line (+ rounding).
            for (const v of q) expect(Math.min(...S.points.slice(1).map((w, n) => segDist(v, S.points[n], w)))).toBeGreaterThanOrEqual(5 - 0.002);
          });
          // The films follow the sagged path: each film's corner on the branch is the sagged
          // point 0.3 of the way along (index 4 from the start, 10 from the landing), not the
          // unsagged one.
          expect(sheets.length).toBe(2);
          expect(sheets[0].c).toEqual(q[4]); expect(sheets[1].c).toEqual(q[10]);
          expect(sheets[0].c).not.toEqual(p[4]); expect(sheets[1].c).not.toEqual(p[10]);
        });
      }
      expect(sagged, String(droop)).toBeGreaterThan(10);
      expect(unreduced, String(droop)).toBeGreaterThan(5);
      expect(straight, String(droop)).toBeGreaterThan(3);
    }
  });

  it("refuses a droop outside 0 to 0.5", () => {
    expect(() => gooWeb(top, bottom, { droop: 0.5 })).not.toThrow();
    for (const v of [-0.01, 0.51, NaN, "0.1", Infinity]) {
      expect(() => gooWeb(top, bottom, { droop: v }), String(v)).toThrow("gooWeb: droop must be a number from 0 to 0.5");
    }
  });

  it("refuses a branches count that is not a whole number ≥ 0", () => {
    for (const v of [-1, 1.5, NaN, "2", Infinity]) {
      expect(() => gooWeb(top, bottom, { branches: v }), String(v)).toThrow("gooWeb: branches must be a whole number ≥ 0");
    }
  });
});

describe("gooWeb: neck and curl", () => {
  const unitOf = (u, v) => { const d = v.map((x, i) => x - u[i]), l = Math.hypot(...d); return d.map((x) => x / l); };
  const dot = (u, v) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
  // A strand is sound when no two neighbouring points repeat and it only ever goes down,
  // turning less than a right angle at each point: it never folds back through itself.
  const sound = (s) => s.points.every((q, i) => {
    if (i === 0) return true;
    const p = s.points[i - 1];
    if (q.join() === p.join() || q[2] > p[2] || q[2] < 0) return false;
    return i === 1 || dot(unitOf(s.points[i - 2], p), unitOf(p, q)) > 0;
  });

  it("the defaults give the old output, exactly", () => {
    // Hashes of the output of goo.js at commit 482edfe7 (after the stopped-strand fix,
    // before neck and curl existed).
    const h = (v) => createHash("sha256").update(JSON.stringify(v)).digest("hex").slice(0, 16);
    const old = { 1: "05c98bbdb3d72d05", 2: "d5eecbd24a648269", 3: "5516732d7d47b689", 12: "69772834e2bd65b2", 40: "25c196a189fb88ff" };
    for (const [seed, hash] of Object.entries(old)) {
      const s = Number(seed);
      const outs = [gooWeb(top, bottom, { seed: s, density: 1 }), gooWeb(top, bottom.slice(0, 1), { seed: s, density: 1 }), gooWeb(top, bottom, { seed: s })];
      // `branches` (2026-12-20) is the one field added since; with none asked it is empty.
      for (const o of outs) expect(o.branches).toEqual([]);
      expect(h(outs.map(({ branches, ...rest }) => rest)), `seed ${seed}`).toBe(hash);
      expect(gooWeb(top, bottom, { seed: s, curl: 0.35 })).toEqual(outs[2]);
    }
  });

  it("neck reaches every strand", () => {
    // density 1: every strand runs through a fork; density 0: every strand is direct.
    for (const [neck, density] of [[0.1, 1], [0.9, 1], [0.1, 0], [0.9, 0]]) {
      const { strands } = gooWeb(top, bottom, { seed: 2, density, neck });
      expect(strands.length).toBe(4);
      for (const s of strands) {
        const at = [0];
        for (let i = 1; i < s.points.length; i++) at.push(at[i - 1] + Math.hypot(...s.points[i].map((v, d) => v - s.points[i - 1][d])));
        const m = Math.min(...s.r);
        const f = at.filter((_, i) => s.r[i] === m).map((v) => v / at.at(-1));
        expect(neck).toBeGreaterThanOrEqual(Math.min(...f) - 1 / 12);
        expect(neck).toBeLessThanOrEqual(Math.max(...f) + 1 / 12);
      }
    }
    expect(() => gooWeb(top, bottom, { neck: 0.05 })).toThrow("gooWeb: neck must be a number from 0.1 to 0.9");
  });

  it("both ends of curl give a valid web at every seed", () => {
    for (const curl of [0, 0.6]) {
      for (const seed of [1, 2, 3, 5, 8, 12, 21, 26, 40]) {
        for (const feet of [bottom, bottom.slice(0, 1)]) {
          const { strands, sheets } = gooWeb(top, feet, { seed, density: 1, membranes: 1, curl });
          valid([...strands, ...sheets]);
          for (const s of strands) expect(sound(s), `curl ${curl}, seed ${seed}`).toBe(true);
        }
      }
    }
    for (const curl of [-0.01, 0.61, NaN, "0.3"]) {
      expect(() => gooWeb(top, bottom, { curl }), String(curl)).toThrow("gooWeb: curl must be a number from 0 to 0.6");
    }
  });

  it("curl 0 meets the junction along each strand's own line; curl 0.6 along one shared direction", () => {
    // The direction each through-tube arrives at its junction, per curl.
    const arrivals = (curl) => {
      const { strands, junctions } = gooWeb(top, bottom, { seed: 2, density: 1, curl });
      return junctions.map((j) => strands
        .filter((s) => s.points.some((q) => q.join() === j.join()))
        .map((s) => { const i = s.points.findIndex((q) => q.join() === j.join()); return unitOf(s.points[i - 1], s.points[i]); }));
    };
    const straight = arrivals(0), curled = arrivals(0.6);
    for (let n = 0; n < straight.length; n++) {
      // At 0 the two strands meet at an angle; at 0.6 they arrive side by side.
      expect(dot(...straight[n])).toBeLessThan(0.95);
      expect(dot(...curled[n])).toBeGreaterThan(0.99);
      expect(dot(...curled[n])).toBeGreaterThan(dot(...straight[n]));
    }
    // The curl value itself moves the curve: the point just past the junction lies further
    // along the shared direction at 0.6 than at 0.35. This layout reaches no bend limit.
    const pastJunction = (curl) => {
      const { strands, junctions } = gooWeb(top, bottom, { seed: 2, density: 1, curl });
      const j = junctions[0], s = strands.find((t) => t.points.some((q) => q.join() === j.join()));
      const i = s.points.findIndex((q) => q.join() === j.join());
      return [j, s.points[i - 1], s.points[i + 1]];
    };
    const [j35, before35, after35] = pastJunction(0.35), [j60, before60, after60] = pastJunction(0.6);
    expect(j60).toEqual(j35);
    expect(after60).not.toEqual(after35);
    expect(before60).not.toEqual(before35);
    // A harder bend keeps the strand closer to the shared line through the junction: the
    // turn between the arriving and leaving segments is smaller at 0.6.
    const turn = (b, j, a) => dot(unitOf(b, j), unitOf(j, a));
    expect(turn(before60, j60, after60)).toBeGreaterThan(turn(before35, j35, after35));
  });

  it("the bend is reduced where a fork sits low or a foot is far out: no strand dips under the ground or rises over its anchor", () => {
    const layouts = {
      "anchors at z 30, feet ±60": [[[-10, 0, 30], [10, 0, 30]], [[-60, 0, 0], [60, 0, 0]]],
      "anchors at z 20, feet ±80": [[[-10, 0, 20], [10, 0, 20]], [[-80, 0, 0], [80, 0, 0]]],
      "anchors 150 mm apart, feet under the middle": [[[-75, 0, 30], [75, 0, 30]], [[-5, 0, 0], [5, 0, 0]]],
    };
    for (const [name, [tops, feet]] of Object.entries(layouts)) {
      for (const curl of [0.35, 0.6]) {
        for (let seed = 1; seed <= 20; seed++) {
          const { strands, sheets } = gooWeb(tops, feet, { seed, density: 1, curl });
          valid([...strands, ...sheets]);
          for (const s of strands) {
            const where = `${name}, curl ${curl}, seed ${seed}`;
            expect(Math.min(...s.points.map((q) => q[2])), where).toBeGreaterThanOrEqual(0);
            expect(Math.max(...s.points.map((q) => q[2])), where).toBeLessThanOrEqual(s.points[0][2]);
            expect(sound(s), where).toBe(true);
          }
        }
      }
    }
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

it("every layout node validates in a union, with no frame and no ellipsoid", () => {
  for (const seed of [1, 7, 23]) {
    const web = gooWeb(top, bottom, { seed, density: 1, membranes: 1 });
    const groups = [web.strands, web.sheets, gooPuddle(bottom, { seed }), gooPuddle([[0, 0, 0]], { seed })];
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
});

it("bad input throws with the helper's name", () => {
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
});

describe("geometry", () => {
  let k;
  beforeAll(async () => {
    const wasm = await Module();
    wasm.setup();
    k = createManifoldKernel(wasm, { quality: "preview" });
  });

  it("a whole goo body builds as one watertight piece at three seeds, at the default curl and both ends", () => {
    for (const [seed, curl] of [3, 12, 40].flatMap((sd) => [[sd, 0.35], [sd, 0], [sd, 0.6]])) {
      const web = gooWeb(top, bottom, { seed, curl });
      const body = goo({ melt: [...web.strands, ...gooPuddle(bottom, { seed })], crisp: web.sheets, k: 6 });
      const root = { kind: "intersect", k: 0, children: [body, { kind: "halfspace", normal: [0, 0, -1], offset: 0 }] };
      const s = k.implicit({ preview: 1.2, root });
      const m = s._m;
      expect(m.status(), `seed ${seed}, curl ${curl}`).toBe("NoError");
      const pieces = m.decompose();
      const count = pieces.length;
      for (const p of pieces) p.delete?.();
      expect(count, `seed ${seed}, curl ${curl}`).toBe(1);
      expect(s.boundingBox().min[2]).toBeGreaterThanOrEqual(-0.05);   // the mesher's tolerance at a cut
    }
  });
});
