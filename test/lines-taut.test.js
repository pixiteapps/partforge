// The lines core's taut solver (spec 2026-11-20-lines-rope-and-cable-design.md): closed
// forms held to hand-worked cases, plus the lines folder's layering.
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, it, expect } from "vitest";
import { solveTaut, ARC_STEP_DEG } from "../src/framework/lines/taut.js";
import { ROPE_MATERIALS, resolveRope } from "../src/framework/lines/materials.js";
import { importsOf } from "./helpers/import-graph.js";

const drum = (name, center, radius, side, extra = {}) => ({ kind: "drum", name, center, radius, side, ...extra });
const D = 1e-9; // a rope this thin puts the pitch circle on the drum, so textbook numbers apply

describe("solveTaut: open lines", () => {
  it("anchor to anchor is the straight distance", () => {
    const r = solveTaut({ d: 1, through: [{ kind: "anchor", at: [0, 0, 0] }, { kind: "anchor", at: [3, 4, 12] }] });
    expect(r.length).toBeCloseTo(13, 12);
    expect(r.wraps).toEqual([]);
    expect(r.spans[0].fleet).toBeCloseTo(Math.atan2(12, 5) * 180 / Math.PI, 9);
  });

  it("a rope over one drum: two tangents and the arc between them", () => {
    // anchors level with the top of a radius-10 drum, 20 either side: the rope lies flat
    // on top, touching at one point, so the wrap is 0 and the length the 40 between them
    const flat = solveTaut({ d: D, through: [{ kind: "anchor", at: [-20, 10, 0] }, drum("a", [0, 0, 0], 10, "cw"), { kind: "anchor", at: [20, 10, 0] }] });
    expect(flat.length).toBeCloseTo(40, 6);
    expect(flat.wraps[0].angle).toBeLessThan(1e-4);
    // three equal drums in a row: the rope grazes the middle one. Rounding puts its exit a
    // hair before its entry, which must read as no wrap, not a whole turn
    const row = solveTaut({ d: 1.3, through: [
      drum("a", [12.330333112801348, 125.73277147386383, 0], 10, "ccw", { fixed: { wrap: 0 } }),
      drum("b", [72.33878382124882, 97.9396837288233, 0], 10, "ccw"),
      drum("c", [121.46575989344427, 75.18638247702431, 0], 10, "ccw", { fixed: { wrap: 0 } }),
    ] });
    expect(row.wraps[1].angle).toBeLessThan(1e-6);
    expect(row.length).toBeCloseTo(120.273, 2);
    // anchors straight below each side of the drum: a half turn over the top
    const over = solveTaut({ d: D, through: [{ kind: "anchor", at: [-10, -30, 0] }, drum("a", [0, 0, 0], 10, "cw"), { kind: "anchor", at: [10, -30, 0] }] });
    expect(over.wraps[0].angle).toBeCloseTo(180, 6);
    expect(over.length).toBeCloseTo(30 + Math.PI * 10 + 30, 6);
  });

  it("the centreline runs at the pitch radius, half a rope outside the drum", () => {
    const r = solveTaut({ d: 2, through: [{ kind: "anchor", at: [-11, -30, 0] }, drum("a", [0, 0, 0], 10, "cw"), { kind: "anchor", at: [11, -30, 0] }] });
    expect(r.wraps[0].radius).toBe(11);
    expect(r.wraps[0].bendRatio).toBe(10);
    expect(r.length).toBeCloseTo(30 + Math.PI * 11 + 30, 9);
  });

  it("whole turns add 360 degrees each, and a lead makes the wrap a helix", () => {
    const base = [{ kind: "anchor", at: [-10, -30, 0] }, null, { kind: "anchor", at: [10, -30, 0] }];
    const at = (extra) => solveTaut({ d: D, through: [base[0], drum("a", [0, 0, 0], 10, "cw", extra), base[2]] });
    expect(at({ turns: 2 }).wraps[0].angle).toBeCloseTo(180 + 720, 6);
    const helix = at({ turns: 2, lead: 3 });
    const theta = (900 * Math.PI) / 180;
    expect(helix.wraps[0].length).toBeCloseTo(Math.hypot(10 * theta, 3 * 2.5), 6);
    expect(helix.wraps[0].w[1] - helix.wraps[0].w[0]).toBeCloseTo(7.5, 6);
    // the far anchor is 7.5 mm off the helix's end axially, 30 away in the plane
    expect(helix.spans[1].fleet).toBeCloseTo(Math.atan2(7.5, 30) * 180 / Math.PI, 6);
  });

  it("a drum at an end holds a termination: its wrap is given, not solved", () => {
    const r = solveTaut({ d: D, through: [drum("a", [0, 0, 0], 10, "ccw", { fixed: { wrap: 90 } }), { kind: "anchor", at: [10, 50, 0] }] });
    expect(r.wraps[0].angle).toBe(90);
    expect(r.length).toBeCloseTo((Math.PI / 2) * 10 + 50, 6);
    const off = solveTaut({ d: D, through: [drum("a", [0, 0, 0], 10, "ccw", { fixed: { wrap: -5 } }), { kind: "anchor", at: [10, 50, 0] }] });
    expect(off.wraps[0]).toMatchObject({ angle: 0, runOff: true });
  });

  it("points trace the centreline, arcs sampled finely", () => {
    const r = solveTaut({ d: D, through: [{ kind: "anchor", at: [-10, -30, 0] }, drum("a", [0, 0, 0], 10, "cw"), { kind: "anchor", at: [10, -30, 0] }] });
    const arcPoints = 180 / ARC_STEP_DEG + 1;
    expect(r.points.length - 2 - arcPoints).toBeLessThanOrEqual(1); // a wrap an ulp past 180 takes one more step
    expect(r.points.length).toBeGreaterThanOrEqual(2 + arcPoints);
    let len = 0;
    for (let i = 1; i < r.points.length; i++) len += Math.hypot(...r.points[i].map((c, j) => c - r.points[i - 1][j]));
    expect(len).toBeLessThan(r.length);
    expect(len).toBeGreaterThan(r.length - 0.05); // chords of a 10 degree arc
  });

  it("does not depend on which way the axis is drawn or where it points", () => {
    const up = solveTaut({ d: 1, through: [{ kind: "anchor", at: [-10, -30, 0] }, drum("a", [0, 0, 0], 10, "cw", { turns: 1 }), { kind: "anchor", at: [10, -30, 0] }] });
    // the same scene turned so the axis is +X (x→y, y→z, z→x)
    const turned = solveTaut({ d: 1, through: [{ kind: "anchor", at: [0, -10, -30] }, drum("a", [0, 0, 0], 10, "cw", { turns: 1, axis: [1, 0, 0] }), { kind: "anchor", at: [0, 10, -30] }] });
    expect(turned.length).toBeCloseTo(up.length, 9);
  });
});

describe("solveTaut: closed loops (a belt)", () => {
  it("two equal pulleys, open: two straights and two half turns", () => {
    const r = solveTaut({ d: D, closed: true, through: [drum("a", [0, 0, 0], 10, "ccw"), drum("b", [50, 0, 0], 10, "ccw")] });
    expect(r.length).toBeCloseTo(2 * 50 + 2 * Math.PI * 10, 6);
    expect(r.wraps.map((w) => w.angle)).toEqual([expect.closeTo(180, 6), expect.closeTo(180, 6)]);
    expect(r.points[0]).toEqual(r.points.at(-1));
  });

  it("unequal pulleys, open: the textbook belt length", () => {
    const R = 30, r0 = 10, C = 80;
    const r = solveTaut({ d: D, closed: true, through: [drum("a", [0, 0, 0], r0, "ccw"), drum("b", [C, 0, 0], R, "ccw")] });
    const beta = Math.asin((R - r0) / C);
    expect(r.length).toBeCloseTo(2 * C * Math.cos(beta) + (Math.PI + 2 * beta) * R + (Math.PI - 2 * beta) * r0, 6);
  });

  it("crossed: the pulleys are wrapped opposite ways and both wraps grow", () => {
    const R = 30, r0 = 10, C = 80;
    const r = solveTaut({ d: D, closed: true, through: [drum("a", [0, 0, 0], r0, "ccw"), drum("b", [C, 0, 0], R, "cw")] });
    const beta = Math.asin((R + r0) / C);
    expect(r.length).toBeCloseTo(2 * C * Math.cos(beta) + (Math.PI + 2 * beta) * (R + r0), 6);
  });
});

describe("solveTaut: refusals", () => {
  const bad = (spec, re) => expect(() => solveTaut(spec)).toThrow(re);
  it("names the field", () => {
    bad({ d: 0, through: [] }, /line: d: must be a positive number/);
    bad({ d: 1, through: [{ kind: "anchor", at: [0, 0, 0] }] }, /through: must list at least two/);
    bad({ d: 1, through: [{ kind: "hook" }, { kind: "anchor", at: [0, 0, 0] }] }, /through\[0\]\.kind/);
    bad({ d: 1, through: [drum("a", [0, 0, 0], 5, "left", { fixed: { wrap: 0 } }), { kind: "anchor", at: [9, 0, 0] }] }, /through\[0\]\.side/);
    bad({ d: 1, through: [drum("a", [0, 0, 0], 5, "ccw"), { kind: "anchor", at: [9, 0, 0] }] }, /through\[0\]\.fixed\.wrap: a drum at the end/);
    bad({ d: 1, through: [{ kind: "anchor", at: [0, 0, 0] }, drum("a", [9, 0, 0], 5, "ccw", { fixed: { wrap: 1 } }), { kind: "anchor", at: [20, 0, 0] }] }, /only a drum at the end/);
    bad({ d: 1, closed: true, through: [{ kind: "anchor", at: [0, 0, 0] }, drum("a", [9, 0, 0], 5, "ccw")] }, /a closed line runs over drums only/);
  });
  it("refuses overlapping drums", () => {
    bad({ d: 1, closed: true, through: [drum("a", [0, 0, 0], 5, "ccw"), drum("b", [3, 0, 0], 5, "cw")] }, /no tangent between/);
  });
});

// Per span, the groove-tangency residual at each end: the span's direction (mm, from this
// end to the other) along the drum's unit radial at the contact point, 0 at a tangent and
// at an anchor. The contact points are read off `points`, whose arcs are sampled as
// solveTaut samples them.
function grooveResiduals(r, through) {
  const sub = (u, v) => u.map((c, i) => c - v[i]);
  const dot = (u, v) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
  const unit = (v) => v.map((c) => c / Math.hypot(...v));
  const ranges = [];
  let idx = 0, w = 0;
  for (const e of through) {
    const steps = e.kind === "anchor" ? 0 : Math.max(1, Math.ceil(r.wraps[w++].angle / ARC_STEP_DEG));
    ranges.push([idx, idx + steps]);
    idx += steps + 1;
  }
  const at = (e, X, Y) => {
    if (e.kind === "anchor") return 0;
    const z = unit(e.axis ?? [0, 0, 1]), rel = sub(X, e.center);
    return dot(unit(sub(rel, z.map((c) => c * dot(rel, z)))), sub(Y, X));
  };
  return r.spans.map((_, i) => {
    const j = (i + 1) % through.length, P = r.points[ranges[i][1]], Q = r.points[ranges[j][0]];
    return [at(through[i], P, Q), at(through[j], Q, P)];
  });
}

describe("skew axes", () => {
  const a = { kind: "anchor", at: [-50, 0, 0] }, b = { kind: "anchor", at: [0, 60, 40] };
  it("one drum between two anchors, axis tilted: both spans are groove-tangent", () => {
    const axis = [0, Math.sin(0.3), Math.cos(0.3)];
    const r = solveTaut({ d: 2, through: [a, { kind: "drum", name: "idler", center: [0, 0, 0], axis, radius: 9, side: "ccw" }, b] });
    // each span is perpendicular to the drum's radial at its contact point
    const pts = r.points, first = pts[1], last = pts[pts.length - 2];
    const radial = (p) => { const w = p[1] * axis[1] + p[2] * axis[2]; return [p[0], p[1] - w * axis[1], p[2] - w * axis[2]]; };
    const dot = (u, v) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
    expect(Math.abs(dot(radial(first), [first[0] - a.at[0], first[1] - a.at[1], first[2] - a.at[2]]))).toBeLessThan(1e-6);
    expect(Math.abs(dot(radial(last), [b.at[0] - last[0], b.at[1] - last[1], b.at[2] - last[2]]))).toBeLessThan(1e-6);
    expect(r.wraps[0].angle).toBeGreaterThan(0);
    expect(r.length).toBeCloseTo(r.spans[0].length + r.spans[1].length + r.wraps[0].length, 9);
  });
  it("two drums on perpendicular axes: tangent at both ends, fleet reported per end", () => {
    const through = [
      { kind: "anchor", at: [-40, -10, 0] },
      { kind: "drum", name: "p", center: [0, 0, 0], axis: [0, 0, 1], radius: 8, side: "ccw" },
      { kind: "drum", name: "q", center: [30, 20, 15], axis: [1, 0, 0], radius: 6, side: "cw" },
      { kind: "anchor", at: [30, 60, 40] }];
    const r = solveTaut({ d: 1, through });
    const s = r.spans[1];
    expect(s.fleet).toBe(Math.max(s.fleetFrom, s.fleetTo));
    expect(Number.isFinite(r.length)).toBe(true);
    const [atP, atQ] = grooveResiduals(r, through)[1];
    expect(Math.abs(atP)).toBeLessThan(1e-6);
    expect(Math.abs(atQ)).toBeLessThan(1e-6);
  });
  it("a drum centred on the other drum's axis still finds its span", () => {
    // p's centre sits on (y = 0) or near q's axis, and q's on p's: aiming each drum at the
    // other's centre has no tangent, but the rope has one, continuous in y
    const at = (y) => {
      const through = [
        { kind: "anchor", at: [-60, -10, 0] },
        { kind: "drum", name: "p", center: [0, y, 0], axis: [0, 0, 1], radius: 8, side: "ccw" },
        { kind: "drum", name: "q", center: [0, 0, 60], axis: [1, 0, 0], radius: 30, side: "cw" },
        { kind: "anchor", at: [0, 80, 100] }];
      return { r: solveTaut({ d: 1, through }), through };
    };
    for (const y of [4, 1]) {
      const { r, through } = at(y);
      for (const end of grooveResiduals(r, through)[1]) expect(Math.abs(end)).toBeLessThan(1e-6);
    }
    let prev = at(9).r.length;
    for (let y = 8.5; y >= 1; y -= 0.5) {
      const len = at(y).r.length;
      expect(Math.abs(len - prev)).toBeLessThan(0.5); // no jump between neighbouring y
      prev = len;
    }
  });
  const nearlyParallel = (tilt) => solveTaut({ d: 1, through: [
    { kind: "anchor", at: [-40, -10, 0] },
    { kind: "drum", name: "p", center: [0, 0, 0], axis: [0, 0, 1], radius: 8, side: "ccw" },
    { kind: "drum", name: "q", center: [30, 5, 0], axis: [0, Math.sin(tilt), Math.cos(tilt)], radius: 6, side: "cw" },
    { kind: "anchor", at: [70, -10, 0] }] });
  it("nearly parallel axes agree with the closed form", () => {
    // by design this runs the PARALLEL path: a 1e-6 tilt is inside the solver's parallel
    // threshold (|cos| within 1e-9 of 1), which keeps parallel results bit for bit
    expect(nearlyParallel(1e-6).length).toBeCloseTo(nearlyParallel(0).length, 4);
  });
  it("the skew solve, nearly parallel, agrees with the closed form", () => {
    const r = nearlyParallel(1e-4);
    // a 1e-4 tilt is past the parallel threshold: the span between the drums reads a
    // different fleet at each end, which the parallel path never does
    expect(r.spans[1].fleetFrom).not.toBe(r.spans[1].fleetTo);
    expect(Math.abs(r.length - nearlyParallel(0).length)).toBeLessThan(1e-6);
  });
  it("a pair no groove-tangent span joins throws a SpecError naming the pair", () => {
    expect(() => solveTaut({ d: 1, through: [
      { kind: "drum", name: "p", center: [0, 0, 0], axis: [0, 0, 1], radius: 8, side: "ccw", fixed: { wrap: 10 } },
      { kind: "drum", name: "q", center: [0, 0, 3], axis: [1, 0, 0], radius: 6, side: "cw", fixed: { wrap: 10 } }] }))
      .toThrow(/through\[0\] to through\[1\]/);
  });
  it("a pair partly in reach of each other, but with no groove-tangent span, is refused", () => {
    // a quarter of p's exit angles see q's circle from outside it, so the scan reaches the
    // pair; none of them closes into a span tangent in both grooves
    expect(() => solveTaut({ d: 1, through: [
      { kind: "anchor", at: [-46, 23.5, -9] },
      { kind: "drum", name: "p", center: [0, 0, 0], axis: [0, 0, 1], radius: 17, side: "ccw" },
      { kind: "drum", name: "q", center: [-18.5, 16, -4], axis: [1, 0, 0], radius: 28, side: "ccw" },
      { kind: "anchor", at: [39, 8, 3] }] }))
      .toThrow(/through\[1\] to through\[2\]: no tangent between these two elements \(no span leaves/);
  });
  it("an anchor inside a drum's circle, seen along the drum's axis, is refused by name", () => {
    expect(() => solveTaut({ d: 1, through: [
      { kind: "anchor", at: [2, 1, 50] },
      { kind: "drum", name: "p", center: [0, 0, 0], axis: [0, 0, 1], radius: 8, side: "ccw" },
      { kind: "drum", name: "q", center: [30, 20, 15], axis: [1, 0, 0], radius: 6, side: "cw" },
      { kind: "anchor", at: [30, 60, 40] }] }))
      .toThrow(/through\[0\] to through\[1\]: no tangent between these two elements \(seen along the drum's axis, the anchor lies inside/);
  });
  // The expected lengths below come from an independent brute force, not from solveTaut:
  // its own tangent and wrap geometry, p's exit angle scanned at 0.001 degrees or finer
  // and bisected, the WHOLE line (spans and both wraps) totalled for every root.
  it("of a pair's groove-tangent spans, the one making the shortest whole line wins, continuously", () => {
    const dir = [0.76705, 0.06041, 0.63874];
    const at = (t) => solveTaut({ d: 1, through: [
      { kind: "anchor", at: [-66.903, -31.077, -29.106] },
      { kind: "drum", name: "p", center: [0, 0, 0], axis: [-0.65269, -0.59527, 0.46868], radius: 10.892, side: "ccw" },
      { kind: "drum", name: "q", center: [35.716, 18.296, -19.081].map((c, k) => c + t * dir[k]), axis: [0.65109, 0.62363, -0.43263], radius: 11.341, side: "cw" },
      { kind: "anchor", at: [85.2, 15.458, 0.527] }] }).length;
    // at t = 7.9, p -> q has three: free spans 47.87, 45.43 and 44.66 mm, whole lines
    // 243.540, 184.426 and 220.565 mm. The SHORTEST SPAN is not the shortest line.
    expect(at(7.9)).toBeCloseTo(184.42580456263815, 6);
    let prev = at(7.3);
    for (let k = 1; k <= 22; k++) {
      const len = at(7.3 + 0.05 * k);
      expect(Math.abs(len - prev)).toBeLessThan(1);
      prev = len;
    }
  });
  it("a leaded loop over a pair with several spans is tangent everywhere, whichever drum is listed first", () => {
    // the pair above (p -> q has three groove-tangent spans) closed into a belt by a third
    // drum, every drum with a lead: the loop's last span moves where the rope leaves the
    // first drum, so the answer must not depend on which drum the list starts with
    const dir = [0.76705, 0.06041, 0.63874];
    const p = { kind: "drum", name: "p", center: [0, 0, 0], axis: [-0.65269, -0.59527, 0.46868], radius: 10.892, side: "ccw", lead: 6 };
    const q = { kind: "drum", name: "q", center: [35.716, 18.296, -19.081].map((c, k) => c + 7.9 * dir[k]), axis: [0.65109, 0.62363, -0.43263], radius: 11.341, side: "cw", lead: 3 };
    const r = { kind: "drum", name: "r", center: [60, -40, 10], axis: [0.3, 0.2, 1], radius: 9, side: "ccw", lead: 6 };
    const lengths = [[p, q, r], [q, r, p], [r, p, q]].map((through) => {
      const res = solveTaut({ d: 1, closed: true, through });
      for (const end of grooveResiduals(res, through).flat()) expect(Math.abs(end)).toBeLessThan(1e-6);
      return res.length;
    });
    expect(Math.abs(lengths[1] - lengths[0])).toBeLessThan(1e-6);
    expect(Math.abs(lengths[2] - lengths[0])).toBeLessThan(1e-6);
  });
  it("two groove-tangent spans closer together than a scan step are found", () => {
    // just after the fold that makes them, the pair leaves p at 15.008 and 15.450 degrees,
    // between one pair of the scan's samples (15.0, 15.5); it holds the shortest line,
    // 188.452 mm against 190.893 for the pair's other span
    const r = solveTaut({ d: 1, through: [
      { kind: "anchor", at: [-48.58469009399414, -24.64557647705078, -3.1788522005081177] },
      { kind: "drum", name: "p", center: [0, 0, 0], axis: [0.6515806752881425, -0.7449683293963012, 0.14305527528732562], radius: 8.150824308395386, side: "ccw" },
      { kind: "drum", name: "q", center: [28.75428229524372, -4.572747328171211, 1.0207338401198105], axis: [-0.6478685664075133, 0.28540200490592554, -0.7062662502603048], radius: 13.63094687461853, side: "cw" },
      { kind: "anchor", at: [90.09189128875732, 16.053266525268555, 17.011864185333252] }] });
    expect(r.length).toBeCloseTo(188.4516435979585, 6);
  });
  it("a range of reachable exit angles narrower than a scan step is searched", () => {
    // p's exit angles that reach q and back are a window under 0.08 degrees wide around
    // -143.92, between two scan samples that both miss; its span makes the shortest line,
    // 214.855 mm against 216.922 for the next
    const r = solveTaut({ d: 1, through: [
      { kind: "anchor", at: [-71.76459312438965, 32.02814340591431, 28.10483694076538] },
      { kind: "drum", name: "p", center: [0, 0, 0], axis: [0.913526745427211, 0.3896940710932249, -0.11665083087554994], radius: 947725 / 2 ** 16, side: "ccw" },
      { kind: "drum", name: "q", center: [29.86743506107421, -0.8653512165851862, -7.861422560002506], axis: [-0.8869755231914214, -0.42760619586934073, 0.17443440748159525], radius: 6.224803924560547, side: "cw" },
      { kind: "anchor", at: [68.24940204620361, -39.75977659225464, -5.510012106969953] }] });
    expect(r.length).toBeCloseTo(214.8547885175067, 6);
  });
  it("a closed loop over three drums, one tilted, closes, every span groove-tangent", () => {
    const through = [
      { kind: "drum", name: "a", center: [0, 0, 0], axis: [0, 0, 1], radius: 8, side: "ccw" },
      { kind: "drum", name: "b", center: [50, 0, 0], axis: [0, 0, 1], radius: 8, side: "ccw" },
      { kind: "drum", name: "c", center: [25, 40, 5], axis: [0.2, 0, 0.98], radius: 8, side: "ccw" }];
    const r = solveTaut({ d: 1, closed: true, through });
    expect(r.points[0]).toEqual(r.points[r.points.length - 1]);
    const ends = grooveResiduals(r, through);
    expect(ends).toHaveLength(3);
    for (const end of ends.flat()) expect(Math.abs(end)).toBeLessThan(1e-6);
  });
});

describe("rope materials", () => {
  const fail = (field, msg) => { throw new Error(`${field}: ${msg}`); };
  it("explicit numbers win over a preset; a preset's EA is an upper bound", () => {
    const p = resolveRope(fail, { d: 2, material: "uhmwpe" });
    expect(p.mu).toBe(ROPE_MATERIALS.uhmwpe.mu);
    expect(p.EA).toBeCloseTo(ROPE_MATERIALS.uhmwpe.modulus * Math.PI, 6);
    expect(p.bound).toBe(true);
    expect(resolveRope(fail, { d: 2, material: "uhmwpe", mu: 0.2, EA: 5000 })).toMatchObject({ mu: 0.2, EA: 5000, bound: false });
    expect(resolveRope(fail, { d: 2 })).toMatchObject({ mu: null, EA: null, bound: false });
  });
  it("an unknown material is an error, never a guess", () => {
    expect(() => resolveRope(fail, { d: 2, material: "string" })).toThrow(/rope\.material: unknown material "string" \(known: uhmwpe\)/);
  });
});

it("the lines folder is core: it imports no domain, no three, no node:", () => {
  const dir = fileURLToPath(new URL("../src/framework/lines/", import.meta.url));
  for (const name of readdirSync(dir).filter((n) => n.endsWith(".js"))) {
    for (const spec of importsOf(readFileSync(dir + name, "utf8"))) {
      expect(spec.startsWith("."), `${name} imports ${spec}`).toBe(true);
      expect(spec.includes("domains/"), `${name} imports ${spec}`).toBe(false);
    }
  }
});
