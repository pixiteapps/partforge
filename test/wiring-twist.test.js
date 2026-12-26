// partforge/wiring's crossings for a twisting joint: throughBore() (a cable straight along the
// axis, which twists) and wrap() (a flat clock-spring round a hub, which winds and unwinds).
import { expect, test, vi } from "vitest";
import { harness, throughBore, wrap, serviceLoop } from "../src/framework/domains/wiring/index.js";
import { readLine } from "../src/framework/lines/read.js";
import { cpuMs } from "./helpers/cpu-pace.js";

const RAD = Math.PI / 180;
const gap = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const drawn = (points) => points.slice(1).reduce((t, p, i) => t + gap(p, points[i]), 0);
const line = (h) => h.lineInfo().lines.bus;
const seg = (h, i = 0) => h.report().runs.bus.segments[i];
const limitOf = (h, what) => line(h).limits.find((l) => l.what === what);
/** The limit every crossing adds, at a pose inside its range. */
const IN_RANGE = { what: "range", value: 0, limit: 0, unit: "°", ok: true };

function thrown(fn) {
  try { fn(); } catch (e) { expect(e.code, e.message).toBe("SPEC"); return e; }
  throw new Error("nothing was thrown");
}

// --- throughBore --------------------------------------------------------------------------

/** A 50 mm bore up Z, its far clip turned by `q`. */
const boreDef = (q, { cable, bore: opts, c1, c2 } = {}) => ({
  cables: { bus: { d: 4, minBend: 12, ...cable } },
  clips: { c1: { at: [0, 0, 0], dir: [0, 0, 1], ...c1 }, c2: { frame: "roll", at: [0, 0, 50], dir: [0, 0, 1], ...c2 } },
  runs: { bus: { cable: "bus", path: ["c1", throughBore({ angle: q, range: [-180, 180], ...opts }), "c2"] } },
});
const roll = (q) => ({ roll: { at: [0, 0, 0], rotate: { axis: "z", deg: q } } });
const bore = (q, o) => harness(boreDef(q, o), roll(q));

test("a bore's twist is the joint's angle over its length, per metre", () => {
  expect(line(bore(90))).toMatchObject({ length: 50, minBend: null, points: [[0, 0, 0], [0, 0, 50]] });
  expect(seg(bore(90))).toEqual({ kind: "throughBore", from: "c1", to: "c2", length: 50, minBend: null, twist: 1800, over: { twist: 3600 }, inside: true });
  expect(seg(bore(-90)).twist).toBe(-1800);
  expect(seg(bore(0, { bore: { range: [30, 60] } }))).toMatchObject({ twist: 0, over: { twist: 1200 }, inside: false });
});

test("the twist limit is there only for a cable that declares maxTwist, and is unsigned", () => {
  expect(line(bore(90)).limits).toEqual([IN_RANGE]);
  const cable = { maxTwist: 2000 };
  expect(line(bore(90, { cable })).limits).toEqual([{ what: "twist", value: 1800, limit: 2000, unit: "°/m", ok: true }, IN_RANGE]);
  expect(limitOf(bore(-90, { cable }), "twist")).toMatchObject({ value: 1800, ok: true });
  expect(limitOf(bore(180, { cable }), "twist")).toMatchObject({ value: 3600, ok: false });
  expect(limitOf(bore(100, { cable }), "twist")).toMatchObject({ value: 2000, ok: true }); // exactly at it
});

test("a run with several bores keeps one twist limit, the worst", () => {
  for (const [a, b] of [[20, 80], [80, 20]]) {
    const d = boreDef(a, { cable: { maxTwist: 1000 } });
    d.clips.c3 = { at: [0, 0, 100], dir: [0, 0, 1] };
    d.runs.bus.path.push(throughBore({ angle: b, range: [0, 90] }), "c3");
    expect(line(harness(d, roll(a))).limits).toEqual([{ what: "twist", value: 1600, limit: 1000, unit: "°/m", ok: false }, IN_RANGE]);
  }
});

test("a bore turned past its range fails by the degrees it is outside", () => {
  const at = (q) => bore(q, { bore: { range: [30, 60] } });
  for (const q of [30, 45, 60, 60 + 1e-9]) expect([limitOf(at(q), "range"), seg(at(q)).inside], `${q}°`).toEqual([IN_RANGE, true]);
  expect(limitOf(at(0), "range")).toEqual({ what: "range", value: 30, limit: 0, unit: "°", ok: false });
  expect(limitOf(at(72.5), "range")).toMatchObject({ value: 12.5, ok: false });
  expect(line(at(0)).points).toHaveLength(2); // still drawn
});

test("a bore's clips must be in line with it, within 1°", () => {
  const tilt = (deg) => [Math.sin(deg * RAD), 0, Math.cos(deg * RAD)];
  expect(() => bore(0, { c2: { dir: tilt(0.9) } })).not.toThrow();
  const e = thrown(() => bore(0, { c2: { dir: tilt(2) } }));
  expect(e.field).toBe("runs.bus.path[1]");
  expect(e.message).toBe('harness: runs.bus.path[1]: the dir of "c2" is 2° off the line from "c1" to "c2" — a cable through a bore runs straight along the twist axis; put both clips on it, their dirs along it');
  expect(thrown(() => bore(0, { c1: { at: [2, 0, 0] } })).message).toContain('the dir of "c1" is 2.3° off');
  expect(thrown(() => bore(0, { c2: { at: [0, 0, 0] } })).message).toMatch(/"c1" and "c2" are at the same place/);
});

// --- wrap ---------------------------------------------------------------------------------

/** A hub turned by `q` inside a fixed housing, listed hub first; `back` lists it housing first. */
const wrapDef = (q, { cable, wrap: opts, hub, box, back = false } = {}) => {
  const s = back ? 1 : -1; // `angle` is the turn of the piece AFTER the crossing
  const x = wrap({ center: [0, 0, 0], axis: [0, 0, 1], angle: s * q, range: [-180, 180], inner: 10, outer: 20, ...opts });
  const way = back ? -1 : 1;
  return {
    cables: { bus: { d: 2, minBend: 5, ...cable } },
    clips: { hub: { frame: "hub", at: [10, 0, 0], dir: [0, way, 0], ...hub }, box: { at: [20, 0, 0], dir: [0, way, 0], ...box } },
    runs: { bus: { cable: "bus", path: back ? ["box", x, "hub"] : ["hub", x, "box"] } },
  };
};
const hubAt = (q) => ({ hub: { at: [0, 0, 0], rotate: { axis: "z", deg: q } } });
const wound = (q, o) => harness(wrapDef(q, o), hubAt(q));
/** The length of the slackest (`b` 1) or tightest (0) spiral of `turns`, by 4 times the steps the wrap itself uses. */
const spiralLength = (inner, outer, turns, b, n = 1024) => {
  const f = (t) => t ** 6 * (7 - 6 * t), slope = (t) => 42 * t ** 5 * (1 - t);
  let sum = 0;
  for (let k = 0; k <= n; k++) {
    const t = k / n, r = b ? 1 - f(1 - t) : f(t), dr = slope(b ? 1 - t : t);
    sum += (k % n ? (k % 2 ? 4 : 2) : 1) * Math.hypot((outer - inner) * dr, 2 * Math.PI * turns * (inner + (outer - inner) * r));
  }
  return sum / (3 * n);
};
const POSES = [-180, -133.7, -90, 0, 12.3, 90, 179, 180];

test("three turns, picked by itself, and one length for every angle", () => {
  const { length } = line(wound(0));
  // the middle of the window between the slackest and the tightest spiral
  const [least, most] = [spiralLength(10, 20, 3.5, 0), spiralLength(10, 20, 2.5, 1)];
  expect(least).toBeCloseTo(275.196, 3);
  expect(most).toBeCloseTo(275.356, 3);
  expect(Math.abs(length - (least + most) / 2)).toBeLessThan(1e-6);
  for (const q of POSES) {
    const l = line(wound(q)), s = seg(wound(q));
    expect(Math.abs(l.length - length)).toBeLessThan(1e-6);
    expect(Math.abs(drawn(l.points) / length - 1), String(q)).toBeLessThan(1e-3);
    expect(s.turns).toBeCloseTo(3 - q / 360, 3); // the hub turning with the winding unwinds it
    expect(s).toMatchObject({ kind: "wrap", from: "hub", to: "box", inside: true });
  }
});

test("the wrap ends exactly on its clips and stays between the two radii", () => {
  for (const q of POSES) {
    const h = wound(q), { points } = line(h), at = h.handleInfo().points;
    expect(points[0]).toEqual(at.hub);
    expect(points.at(-1)).toEqual(at.box);
    const r = points.map((p) => Math.hypot(p[0], p[1]));
    expect(Math.min(...r)).toBeGreaterThan(10 - 1e-9);
    expect(Math.max(...r)).toBeLessThan(20 + 1e-9);
    r.slice(1).forEach((v, i) => expect(v).toBeGreaterThan(r[i] - 1e-9));
    // it winds one way, the turns it says
    const total = points.slice(1).reduce((t, p, i) => t + Math.atan2(points[i][0] * p[1] - points[i][1] * p[0], points[i][0] * p[0] + points[i][1] * p[1]), 0);
    expect(total / (2 * Math.PI)).toBeCloseTo(seg(h).turns, 3);
  }
});

test("either listing is the same cable, with the angle's sign turned and the turns kept", () => {
  for (const turns of [3, -3]) for (const q of [-180, 41, 180]) {
    const way = Math.sign(turns), dir = [0, way, 0], against = [0, -way, 0];
    const a = wound(q, { wrap: { turns }, hub: { dir }, box: { dir } });
    const b = wound(q, { wrap: { turns }, back: true, hub: { dir: against }, box: { dir: against } });
    expect(line(b).length).toBeCloseTo(line(a).length, 9);
    line(b).points.toReversed().forEach((p, i) => expect(gap(p, line(a).points[i])).toBeLessThan(1e-9));
    expect(seg(b).turns).toBe(seg(a).turns);
    expect(seg(b).over).toEqual(seg(a).over);
    expect([a, b].map((h) => h.report().runs.bus.kink)).toEqual([null, null]);
  }
});

/**
 * A hub that turns over `travel` (its own angles about +Z), at `q` of it. `turns` winds about
 * +Z too; `up` is the way the wrap's axis points along Z, `on` the frame it is given in.
 */
const turning = (q, travel, { turns, up = 1, on, back = false, d = 2 } = {}) => {
  const s = (back ? 1 : -1) * up, range = travel.map((a) => s * a + 0).toSorted((a, b) => a - b);
  // with no turns given the winding is counterclockwise about the wrap's own axis
  const dir = [0, (Math.sign(turns ?? 0) || up) * (back ? -1 : 1), 0];
  return wound(q, {
    back, cable: { d }, hub: { dir }, box: { dir },
    wrap: { frame: on, axis: [0, 0, up], angle: s * q, range, turns: turns == null ? undefined : turns * up },
  });
};
const LISTINGS = [1, -1].flatMap((up) => [undefined, "hub"].flatMap((on) => [false, true].map((back) => ({ up, on, back }))));

// The hub turning the way the spiral winds unwinds it, so a travel of 0 to 270 and one of -270
// to 0 are different jobs, and so are the two windings. Counting the turn the wrong way round
// shows on no travel that is the same both ways.
test.each([
  // the hub's travel, the turns asked, the turns at 0, and the fewest and most over the travel
  [[0, 270], 3, 3, 2.25, 3], [[0, 270], -2, -2, 2, 2.75], [[-270, 0], 2, 2, 2, 2.75], [[-270, 0], -3, -3, 2.25, 3],
])("a hub travelling %j with %d turns asked winds from the right end", (travel, turns, at0, few, most) => {
  const length = (spiralLength(10, 20, most, 0) + spiralLength(10, 20, few, 1)) / 2;
  expect(length).toBeCloseTo(few === 2 ? 218.434 : 241.948, 3);
  for (const o of LISTINGS) for (const q of [travel[0], 100 * Math.sign(travel[0] + travel[1]), travel[1]]) {
    const h = turning(q, travel, { ...o, turns });
    expect(Math.abs(line(h).length - length), JSON.stringify(o)).toBeLessThan(1e-6);
    expect(seg(h).turns).toBeCloseTo(o.up * (at0 - q / 360), 3);
    expect(seg(h).inside).toBe(true);
    expect(h.report().runs.bus.kink).toBeNull();
  }
});

test("automatic turns and the least number go by the end that unwinds", () => {
  for (const { up, on, back } of LISTINGS) {
    const o = { up, on, back }, unwinds = up > 0 ? [0, 270] : [-270, 0], windsUp = up > 0 ? [-270, 0] : [0, 270];
    expect(seg(turning(0, unwinds, o)), JSON.stringify(o)).toMatchObject({ turns: 3, length: 241.948, auto: true });
    expect(seg(turning(0, windsUp, o)), JSON.stringify(o)).toMatchObject({ turns: 2, length: 218.434, auto: true });
    for (const [travel, turns] of [[[0, 270], 2], [[-270, 0], -2]]) {
      const asked = turns * up;
      expect(thrown(() => turning(0, travel, { ...o, turns })).message)
        .toMatch(new RegExp(`${asked} turns between radius 10 and 20 cannot take up .* — use at least 3${asked < 0 ? ", wound the same way \\(-3\\)" : ""}$`));
    }
  }
});

test("spacing is the closest two neighbouring turns come, now and over the range", () => {
  // where a turn is a whole number of samples (45), read off the points drawn
  for (const q of [-72, 0, 72]) {
    const h = wound(q, { wrap: { turns: 5 } }), r = line(h).points.map((p) => Math.hypot(p[0], p[1]));
    expect(seg(h).spacing).toBeCloseTo(Math.min(...r.slice(45).map((v, i) => v - r[i])), 2);
  }
  const all = Array.from({ length: 73 }, (_, i) => seg(wound(-180 + 5 * i)).spacing);
  expect(seg(wound(0)).over.spacing).toBeCloseTo(Math.min(...all), 2);
  expect(seg(wound(0)).over.spacing).toBe(0.033); // three turns there leave next to nothing
  // under one full turn there is no neighbour
  const o = { wrap: { turns: 0.75, range: [-20, 20] }, box: { at: [0, -20, 0], dir: [1, 0, 0] } };
  expect(seg(wound(0, o))).toMatchObject({ turns: 0.75, spacing: null, over: { spacing: null } });
  // and with one only at part of the range, it is that part's
  const one = { wrap: { turns: 1, range: [-90, 90], outer: 40 }, box: { at: [40, 0, 0] } };
  expect(seg(wound(45, one)).spacing).toBeNull();
  expect(seg(wound(45, one)).over.spacing).toBeGreaterThan(0);
  expect(seg(wound(45, one)).over.spacing).toBe(seg(wound(-90, one)).spacing);
});

test("automatic turns keep the cable off itself where any number does, and are the fewest otherwise", () => {
  const auto = (d) => seg(wound(0, { cable: { d } }));
  expect(auto(0.5)).toMatchObject({ turns: 4, over: { spacing: 0.547 } });
  expect(auto(0.02)).toMatchObject({ turns: 3 });
  expect(auto(0.6)).toMatchObject({ turns: 5 });
  expect(auto(2)).toMatchObject({ turns: 3, over: { spacing: 0.033 } }); // none does
  // turns that were asked for are used as they are, and a wrap that touches itself is no limit
  const h = wound(0, { cable: { d: 0.5 }, wrap: { turns: 3 } });
  expect(seg(h)).toMatchObject({ turns: 3, over: { spacing: 0.033 } });
  expect(line(h).limits.map((l) => l.what)).toEqual(["bend", "range"]);
});

test("the hub's clip is the one nearer inner, however close the radii", () => {
  for (const back of [false, true]) {
    const dir = [0, back ? -1 : 1, 0];
    const h = wound(0, { back, wrap: { outer: 10.008, range: [-0.1, 0.1] }, hub: { dir }, box: { at: [10.008, 0, 0], dir } });
    expect(h.report().runs.bus.kink).toBeNull();
    expect(line(h).points.map((p) => Math.hypot(p[0], p[1])).at(back ? 0 : -1)).toBeCloseTo(10.008, 9);
  }
});

test("a range far from angle 0 is refused, not run out of memory on", () => {
  for (const range of [[1e13, 1e13 + 90], [-1e13 - 90, -1e13], [1e6, 1e6 + 90]]) for (const turns of [undefined, 3, -3]) {
    expect(thrown(() => wound(0, { wrap: { range, turns } })).message).toMatch(/no wrap of up to 100 turns between radius 10 and 20 can take up/);
  }
});

test("negative turns wind the other way about the axis", () => {
  const h = wound(90, { wrap: { turns: -3 } });
  expect(seg(h).turns).toBe(-3.25);
  const [p, q] = line(h).points; // the hub's clip is at 90°, so clockwise is toward +x
  expect(q[0]).toBeGreaterThan(p[0] + 0.5);
});

test("too few turns are refused, giving the least number", () => {
  const bad = (turns, range = [-180, 180]) => thrown(() => wound(0, { wrap: { turns, range } }));
  expect(bad(2).message).toBe("harness: runs.bus.path[1]: 2 turns between radius 10 and 20 cannot take up ±180° — use at least 3");
  expect(bad(-2).message).toBe("harness: runs.bus.path[1]: -2 turns between radius 10 and 20 cannot take up ±180° — use at least 3, wound the same way (-3)");
  expect(bad(1, [0, 360]).message).toMatch(/^harness: runs\.bus\.path\[1\]: 1 turn between radius 10 and 20 cannot take up 0° to 360° — use at least \d$/);
  expect(() => wound(0, { wrap: { turns: 4 } })).not.toThrow();
  expect(thrown(() => wound(0, { wrap: { outer: 10.03 }, box: { at: [10.03, 0, 0] } })).message)
    .toMatch(/no wrap of up to 100 turns between radius 10 and 10\.03 can take up ±180° — make the gap wider or the range smaller$/);
});

test("the clips' own places decide the fraction of a turn", () => {
  const box = { at: [0, 20, 0], dir: [-1, 0, 0] };
  expect(seg(wound(0, { box })).turns).toBe(3.25);
  expect(seg(wound(0, { box, wrap: { turns: 4 } })).turns).toBe(4.25);
  expect(seg(wound(0, { box, wrap: { turns: 4.25 } })).turns).toBe(4.25); // not added twice
  // clips on opposite sides: half a turn more, the same one at every angle
  const far = { at: [-20, 0, 0], dir: [0, -1, 0] };
  for (const q of POSES) expect(seg(wound(q, { box: far })).turns).toBeCloseTo(3.5 - q / 360, 3);
});

test("a wrap's bend is held to minBendMoving, and read over the range", () => {
  const cable = { minBendMoving: 10.2 };
  const s = seg(wound(0, { cable }));
  const all = Array.from({ length: 73 }, (_, i) => line(wound(-180 + 5 * i, { cable })).minBend);
  expect(s.over.minBend).toBeCloseTo(Math.min(...all), 2);
  // wound up the most, the cable lies round the hub: tightest right at its clip, at the hub's
  // own radius. Unwound, it is lifting away from there already.
  expect(limitOf(wound(-180, { cable }), "bend")).toMatchObject({ limit: 10.2, ok: false });
  expect(s.over.minBend).toBeCloseTo(10, 2);
  expect(limitOf(wound(180, { cable }), "bend")).toMatchObject({ limit: 10.2, ok: true });
  expect(line(wound(0, { cable })).limits.map((l) => l.what)).toEqual(["bend", "range"]);
});

test("the bend reported is that of the curve drawn", () => {
  const radius = ([p, q, s]) => {
    const cross = (q[0] - p[0]) * (s[1] - q[1]) - (q[1] - p[1]) * (s[0] - q[0]);
    return (gap(p, q) * gap(q, s) * gap(p, s)) / (2 * Math.abs(cross));
  };
  for (const q of POSES) {
    const { points, minBend } = line(wound(q));
    const circles = points.slice(2).map((_, i) => radius(points.slice(i, i + 3)));
    expect(Math.min(...circles) / minBend, String(q)).toBeGreaterThan(0.998);
    expect(Math.min(...circles) / minBend, String(q)).toBeLessThan(1.01);
  }
});

test("tangential clips have no kink at any angle, and any other clip has its own", () => {
  for (const turns of [undefined, 4, 6]) for (const q of POSES) {
    expect(wound(q, { wrap: { turns } }).report().runs.bus.kink).toBeNull();
    // and what is drawn does leave each clip along the tangent, to half a sample's turn
    const { points } = line(wound(q, { wrap: { turns } }));
    const off = (u, v) => Math.acos((u[0] * v[0] + u[1] * v[1]) / (Math.hypot(...u) * Math.hypot(...v))) / RAD;
    const leg = (i) => [points.at(i)[0] - points.at(i - 1)[0], points.at(i)[1] - points.at(i - 1)[1]];
    expect(off(leg(1), [-points[0][1], points[0][0]])).toBeLessThan(4.6);
    expect(off(leg(-1), [0, 1])).toBeLessThan(4.6);
  }
  expect(wound(0, { hub: { dir: [Math.sin(0.05), Math.cos(0.05), 0] } }).report().runs.bus.kink).toEqual({ at: "hub", angle: 2.865 });
  // a clip pointing outward is a right angle off
  const h = wound(0, { hub: { dir: [1, 0, 0] } });
  expect(limitOf(h, "kink")).toMatchObject({ ok: false });
  expect(h.report().runs.bus.kink.at).toBe("hub");
  expect(h.report().runs.bus.kink.angle).toBe(90);
  // and so is one tilted out of the plane
  expect(wound(0, { box: { dir: [0, Math.cos(0.5), Math.sin(0.5)] } }).report().runs.bus.kink).toMatchObject({ at: "box" });
});

test("a clip off its radius or off the hub's plane is refused by name", () => {
  const off = (o) => thrown(() => wound(0, o)).message;
  expect(off({ hub: { at: [12, 0, 0] } })).toBe('harness: runs.bus.path[1]: "hub" is 12 mm from the axis — it must be at inner (10 mm), "box" being at outer');
  expect(off({ box: { at: [21, 0, 0] } })).toBe('harness: runs.bus.path[1]: "box" is 21 mm from the axis — it must be at outer (20 mm), "hub" being at inner');
  expect(off({ box: { at: [10, 0, 0] } })).toContain('"box" is 10 mm from the axis — it must be at outer');
  expect(off({ hub: { at: [12, 0, 0] }, box: { at: [21, 0, 0] } })).toContain('"hub" is 12 mm from the axis — it must be at inner (10 mm) or outer (20 mm)');
  expect(off({ box: { at: [20, 0, 1] } })).toBe('harness: runs.bus.path[1]: "box" is 1 mm out of the hub\'s plane (through center, square to axis) — a wrap is flat; move the clip or center');
  expect(() => wound(0, { hub: { at: [10.009, 0, 0.009] } })).not.toThrow();
});

test("outside its range a wrap is solved while its length serves, then refused by angle", () => {
  const o = { wrap: { turns: 6 } }; // room to spare
  expect(seg(wound(200, o)).inside).toBe(false);
  expect(limitOf(wound(200, o), "range")).toEqual({ what: "range", value: 20, limit: 0, unit: "°", ok: false });
  expect(limitOf(wound(180, o), "range")).toEqual(IN_RANGE);
  expect(line(wound(200, o)).length).toBe(line(wound(0, o)).length);
  expect(thrown(() => wound(200)).message).toMatch(/^harness: runs\.bus\.path\[1\]: the 275\.\d+ mm wrap from "hub" to "box" cannot take up -200° — it is as long as its range \(±180°\) needs$/);
  expect(() => wound(-2000)).toThrow(/cannot take up 2000°/);
});

test("the whole arrangement moved rigidly is the same wrap", () => {
  const d = wrapDef(35, { wrap: { frame: "base" } });
  d.clips.box.frame = "base";
  const base = { at: [31, -7, 12], rotate: [{ axis: "x", deg: 41 }, { axis: "z", deg: 163 }] };
  const l = line(harness(d, { base, hub: { parent: "base", ...hubAt(35).hub } })), still = line(wound(35));
  expect(l.length).toBeCloseTo(still.length, 9);
  expect(l.minBend).toBeCloseTo(still.minBend, 9);
});

test("a pose gives the same bits whatever was solved before it", async () => {
  const a = line(wound(41.3));
  vi.resetModules();
  const fresh = await import("../src/framework/domains/wiring/index.js");
  for (const q of [-180, 12.9, 77]) fresh.harness(wrapDef(q), hubAt(q));
  expect(fresh.harness(wrapDef(41.3), hubAt(41.3)).lineInfo().lines.bus).toEqual(a);
});

// --- both ---------------------------------------------------------------------------------

test("every info call is plain JSON with these crossings in it, and the core reads the line", () => {
  for (const h of [bore(90, { cable: { maxTwist: 2000 } }), wound(25)]) {
    for (const call of ["lineInfo", "report", "handleInfo", "harnessInfo"]) expect(JSON.parse(JSON.stringify(h[call]())), call).toStrictEqual(h[call]());
    expect(readLine({ w: h }, { name: "bus", on: "w", line: "bus" })).toMatchObject({ limits: line(h).limits });
  }
  expect(bore(90).harnessInfo().runs.bus.path[1]).toEqual({ crossing: "throughBore", angle: 90, range: [-180, 180] });
  expect(wound(25).harnessInfo().runs.bus.path[1]).toEqual({ crossing: "wrap", center: [0, 0, 0], axis: [0, 0, 1], angle: -25, range: [-180, 180], inner: 10, outer: 20 });
});

test.each([
  [throughBore, { angle: 0, range: [0, 1] }, "angle", NaN], [throughBore, { angle: 0, range: [0, 1] }, "range", [1, 0]],
  ...[["frame", 3], ["center", [0, 0]], ["axis", [0, 0, 0]], ["angle", "x"], ["range", [5, 5]], ["inner", 0], ["outer", 10], ["outer", 9], ["outer", NaN], ["turns", 0], ["turns", NaN], ["turns", 101]]
    .map(([f, v]) => [wrap, { center: [0, 0, 0], axis: [0, 0, 1], angle: 0, range: [-90, 90], inner: 10, outer: 20 }, f, v]),
])("%o refuses a bad field", (helper, good, field, value) => {
  const kind = helper(good).crossing;
  const e = thrown(() => helper({ ...good, [field]: value }));
  expect(e.field).toBe(field);
  expect(e.message.startsWith(`${kind}: ${field}: `), e.message).toBe(true);
});

test("numbers too large to calculate with are refused, not written as null", () => {
  expect(thrown(() => harness(boreDef(1e308, { c2: { at: [0, 0, 1e-3] } }), roll(0))).message).toMatch(/too large to calculate with/);
});

test("a wrap, a loop and a bore in one run each give their own limit", () => {
  const d = boreDef(90, { cable: { maxTwist: 2000 } });
  Object.assign(d.clips, { c3: { frame: "roll", at: [0, 0, 60], dir: [0, 0, 1] }, c4: { frame: "roll", at: [30, 0, 60], dir: [0, 0, -1] } });
  d.runs.bus.path.push("c3", serviceLoop({ frame: "roll", center: [15, 0, 50], axis: [0, 1, 0], angle: 0, range: [-20, 20], bulge: [0, 0, 1] }), "c4");
  expect(line(harness(d, roll(90))).limits.map((l) => l.what).toSorted()).toEqual(["bend", "flip", "kink", "range", "twist"]);
});

test("500 poses of one wrap run in under a second", () => {
  const t0 = cpuMs();
  for (let i = 0; i < 500; i++) wound(-180 + (360 * i) / 499);
  expect(cpuMs() - t0).toBeLessThan(1000);
});
