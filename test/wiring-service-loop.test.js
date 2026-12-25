// partforge/wiring's serviceLoop(): a flat loop of cable beside a hinge, one length for the
// joint's whole travel. The arrangement throughout: two arms about Z, a clip on each, off to
// the side the loop bulges.
import { expect, test, vi } from "vitest";
import { harness, serviceLoop } from "../src/framework/domains/wiring/index.js";
import { readLine } from "../src/framework/lines/read.js";
import { cpuMs } from "./helpers/cpu-pace.js";

const RAD = Math.PI / 180;
const gap = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const angle = (u, v) => Math.acos(Math.min(1, (u[0] * v[0] + u[1] * v[1] + u[2] * v[2]) / (Math.hypot(...u) * Math.hypot(...v))));

/** Two arms at joint angle `q`; `arm2`, `off2` and `lean2` are the turning side's. `base` places the whole thing. */
const def = (q, { arm = 25, arm2 = arm, off = 12, off2 = off, lean = 0.6, lean2 = lean, cable, loop, c1, c2 } = {}) => ({
  cables: { bus: { d: 4, minBend: 5, ...cable } },
  clips: {
    c1: { frame: "base", at: [-arm, off, 0], dir: [Math.cos(lean), Math.sin(lean), 0], ...c1 },
    c2: { frame: "arm", at: [arm2, off2, 0], dir: [Math.cos(lean2), -Math.sin(lean2), 0], ...c2 },
  },
  runs: { bus: { cable: "bus", path: ["c1", serviceLoop({ frame: "base", center: [0, 0, 0], axis: [0, 0, 1], angle: q, range: [-90, 90], bulge: [0, 1, 0], ...loop }), "c2"] } },
});
const frames = (q, base = {}) => ({ base: { at: [0, 0, 0], ...base }, arm: { parent: "base", at: [0, 0, 0], rotate: { axis: "z", deg: q } } });
const hinge = (q, o, base) => harness(def(q, o), frames(q, base));
const line = (h) => h.lineInfo().lines.bus;
const loop = (h) => h.report().runs.bus.segments.find((s) => s.kind === "serviceLoop");
const limitOf = (h, what) => line(h).limits.find((l) => l.what === what);
const POSES = [-90, -61.3, -20, 0, 13.7, 45, 89, 90];
// the clips' distance at joint angle q, for two arms alike
const chordAt = (q, arm = 25, off = 12) => Math.hypot(arm * Math.cos(q * RAD) - off * Math.sin(q * RAD) + arm, arm * Math.sin(q * RAD) + off * Math.cos(q * RAD) - off);

function thrown(fn) {
  try { fn(); } catch (e) { expect(e.code, e.message).toBe("SPEC"); return e; }
  throw new Error("nothing was thrown");
}

test("the loop runs from clip to clip, leaving and arriving along their dirs", () => {
  for (const q of POSES) {
    const { points, length, minBend } = line(hinge(q));
    const c = Math.cos(q * RAD), s = Math.sin(q * RAD);
    expect(points[0]).toEqual([-25, 12, 0]);
    expect(gap(points.at(-1), [25 * c - 12 * s, 25 * s + 12 * c, 0])).toBeLessThan(1e-12);
    const seg = (i) => points.at(i).map((v, k) => v - points.at(i - 1)[k]);
    const off = Math.max(angle(seg(1), [Math.cos(0.6), Math.sin(0.6), 0]), angle(seg(-1), [Math.cos(q * RAD - 0.6), Math.sin(q * RAD - 0.6), 0]));
    if (q <= 45) expect(off).toBeLessThan(0.1);
    // the first segment is a chord of the bend, so it is off by up to half a segment's turn:
    // 0.14 rad where this loop is tightest, at 90°
    expect(off).toBeLessThanOrEqual(length / 48 / 2 / minBend + 1e-6);
    // the length reported is the length drawn
    expect(points.slice(1).reduce((t, p, i) => t + gap(p, points[i]), 0)).toBeCloseTo(length, 6);
  }
});

test("minBend picks one length for the whole range, just long enough", () => {
  const { length } = line(hinge(0));
  for (const q of POSES) {
    const h = hinge(q), s = loop(h);
    expect(line(h).length).toBeCloseTo(length, 9);
    expect(s).toMatchObject({ auto: true, inside: true, flipAt: null, from: "c1", to: "c2" });
    expect(s.over.minBend).toBeGreaterThanOrEqual(5);
    expect(s.over.minBend).toBeLessThan(5.1);
    expect(s.spare).toBeCloseTo(length - chordAt(q), 3);
    expect(s.minBend).toBeGreaterThanOrEqual(s.over.minBend - 1e-3);
  }
  // no angle between two scanned ones is tighter than the cable allows
  for (let q = -90; q <= 90; q += 0.7) expect(limitOf(hinge(q), "bend").ok, String(q)).toBe(true);
});

test("a loop is judged by minBendMoving", () => {
  const h = hinge(0, { cable: { minBendMoving: 8 } });
  expect(loop(h).over.minBend).toBeGreaterThanOrEqual(8);
  expect(line(h)).toMatchObject({ minBendLimit: 8 });
  expect(limitOf(h, "bend")).toMatchObject({ limit: 8, unit: "mm", ok: true });
});

test("an explicit length is used as given", () => {
  const h = hinge(20, { loop: { length: 80 } });
  expect(line(h).length).toBe(80);
  expect(loop(h)).toMatchObject({ length: 80, auto: false });
});

test("the whole arrangement moved rigidly is the same loop", () => {
  const still = line(hinge(35));
  for (const base of [{ at: [31, -7, 12], rotate: [{ axis: "x", deg: 41 }, { axis: "z", deg: 163 }] }, { at: [0, 0, 0], rotate: { axis: "y", deg: 180 } }]) {
    const l = line(hinge(35, {}, base));
    expect(l.length).toBeCloseTo(still.length, 9);
    expect(l.minBend).toBeCloseTo(still.minBend, 9);
  }
});

test("a length that does not reach is refused at the angle the clips are farthest apart", () => {
  const scan = Array.from({ length: 65 }, (_, i) => -90 + (180 * i) / 64);
  const far = scan.reduce((a, b) => (chordAt(b) > chordAt(a) ? b : a));
  const [q, mm] = [far.toFixed(1), chordAt(far).toFixed(1)];
  expect([q, mm]).toEqual(["-50.6", "55.5"]);
  expect(chordAt(90).toFixed(1)).toBe("18.4");
  const e = thrown(() => hinge(90, { loop: { length: 40 } }));
  expect(e.message).toBe(`harness: runs.bus.path[1]: a 40 mm loop does not reach from "c1" to "c2" at ${q}° (it needs at least ${mm} mm)`);
  expect(e.field).toBe("runs.bus.path[1]");
});

test("a pose outside the range is solved, marked, and refused when the loop does not reach", () => {
  const o = { loop: { range: [60, 90] } }, short = { loop: { range: [85, 90], length: 30 } };
  expect(loop(hinge(50, o))).toMatchObject({ inside: false, length: loop(hinge(75, o)).length });
  expect(() => hinge(87, short)).not.toThrow();
  expect(thrown(() => hinge(-50, short)).message).toMatch(/does not reach from "c1" to "c2" at -50° \(it needs at least 55\.5 mm\)$/);
});

test("clips that meet along the travel are refused, naming the angle", () => {
  for (const range of [[-90, 90], [-90, 111]]) { // on a scanned angle and between two
    expect(thrown(() => hinge(0, { arm: 15, off: 15, loop: { range } })).message)
      .toBe('harness: runs.bus.path[1]: the clips "c1" and "c2" meet at 90° — a loop needs room between its ends; move one of them');
  }
  expect(() => hinge(0, { arm: 15, off: 15, loop: { range: [-90, 80] } })).not.toThrow();
});

// --- flips --------------------------------------------------------------------------------

test("clips leaning against the bulge flip the loop, at an angle the report names", () => {
  const h = hinge(0, { lean: -1.2 }), { flipAt } = loop(h);
  expect(limitOf(h, "flip")).toMatchObject({ limit: 0, unit: "°", ok: false });
  expect(limitOf(h, "flip").value).toBeGreaterThan(15);
  // the shape either side of that angle really is another one, and no angle's reading differs
  const tail = (q) => line(hinge(q, { lean: -1.2 })).points[24];
  expect(gap(tail(flipAt - 0.1), tail(flipAt + 0.1))).toBeGreaterThan(5);
  expect(gap(tail(flipAt - 0.3), tail(flipAt - 0.1))).toBeLessThan(0.5);
  expect(loop(hinge(77, { lean: -1.2 })).flipAt).toBe(flipAt);
});

test("a gentle lean against the bulge flips only a loop long enough to swing over", () => {
  expect(loop(hinge(0, { lean: -0.6 })).flipAt).toBeNull(); // the automatic 92.7 mm
  expect(loop(hinge(0, { lean: -0.6, loop: { length: 130 } })).flipAt).toBeCloseTo(88.75, 1);
});

test("clips leaning with the bulge do not flip, and the limit says so", () => {
  for (const lean of [0.3, 0.6, 0.9]) {
    const h = hinge(0, { lean });
    expect(loop(h).flipAt).toBeNull();
    expect(limitOf(h, "flip")).toEqual({ what: "flip", value: 0, limit: 0, unit: "°", ok: true });
  }
});

test("a hair of the travel where the solver lands in another shape and comes back is not a flip", () => {
  const o = { arm: 37.6, arm2: 13.8, off: 6.9, off2: 14.3, lean: -1.1, lean2: -0.3, loop: { length: 163, range: [55, 87] } };
  // at 83° the pose itself is drawn as the solver gives it, bent far tighter than its neighbours
  expect(line(hinge(83, o)).minBend).toBeLessThan(9);
  for (const q of [82, 84]) expect(line(hinge(q, o)).minBend).toBeGreaterThan(17);
  const s = loop(hinge(60, o));
  expect(s.flipAt).toBeNull();
  expect(s.over.minBend).toBeGreaterThan(17);
  // and the same with the slip at the very end of the range
  expect(loop(hinge(60, { ...o, loop: { length: 163, range: [55, 83] } }))).toMatchObject({ flipAt: null, over: { minBend: s.over.minBend } });
});

test("a shape held over a few degrees and lost again is two flips, not a slip", () => {
  const o = { arm: 12.444, arm2: 35.27, off: 7.557, off2: 6.834, lean: -0.417, lean2: -0.703, loop: { length: 51.494 } };
  expect(limitOf(hinge(0, o), "flip").ok).toBe(false);
  expect(loop(hinge(0, o)).flipAt).toBeGreaterThan(31);
  expect(loop(hinge(0, o)).flipAt).toBeLessThan(37);
});

test("a flip beside a pose the solver cannot read is still found", () => {
  expect(loop(hinge(0, { lean: -0.8, loop: { length: 130 } })).flipAt).toBeCloseTo(83, 0);
});

test("the loop turns the way it bulges, however far round the far clip points", () => {
  // out at 1.2 rad and in at 2.5: over the top and round (-4.98 rad), not 1.3 rad the short way
  const { points } = line(hinge(0, { lean: 1.2, lean2: -2.5, loop: { range: [-20, 20], length: 120 } }));
  const at = points.slice(1).map((p, i) => Math.atan2(p[1] - points[i][1], p[0] - points[i][0]));
  const turned = at.slice(1).reduce((t, a, i) => { const d = a - at[i]; return t + d - 2 * Math.PI * Math.round(d / (2 * Math.PI)); }, 0);
  expect(turned).toBeLessThan(-4.5);
});

test("a limit no loop can meet keeps the longest one tried, and fails where it is tightest", () => {
  const cable = { minBend: 60 };
  const far = Math.max(...Array.from({ length: 65 }, (_, i) => chordAt(-90 + (180 * i) / 64)));
  const { over, length } = loop(hinge(0, { cable }));
  expect(length).toBeCloseTo(3 * far, 3);
  const h = hinge(over.at, { cable });
  expect(limitOf(h, "bend")).toMatchObject({ limit: 60, ok: false });
  expect(limitOf(h, "bend").value).toBeCloseTo(over.minBend, 2);
});

// --- which way the cable goes, and what bulge and the frames mean ---------------------------

test("a clip's fixed leg says which way the cable goes through it; a port has one way", () => {
  const plain = line(hinge(30)).points;
  const lead = [-25 - 20 * Math.cos(0.6), 12 - 20 * Math.sin(0.6), 0], tail = [25 + 20 * Math.cos(0.6), 12 - 20 * Math.sin(0.6), 0];
  const d = def(30, { c1: { dir: [-Math.cos(0.6), -Math.sin(0.6), 0] }, c2: { dir: [-Math.cos(0.6), Math.sin(0.6), 0] } });
  Object.assign(d.clips, { c0: { frame: "base", at: lead }, c3: { frame: "arm", at: tail } });
  const { path } = d.runs.bus;
  path.unshift("c0"); path.push("c3");
  const pts = line(harness(d, frames(30))).points;
  expect(pts).toHaveLength(plain.length + 2);
  pts.slice(1, -1).forEach((p, i) => expect(gap(p, plain[i])).toBeLessThan(1e-9));

  // ports: out of the first along its dir, into the last against it
  const p = def(30);
  p.ports = { c1: p.clips.c1, c2: { ...p.clips.c2, dir: p.clips.c2.dir.map((v) => -v) } };
  delete p.clips;
  line(harness(p, frames(30))).points.forEach((q, i) => expect(gap(q, plain[i])).toBeLessThan(1e-9));
});

test("bulge picks the side, and may be given in the frame that turns", () => {
  const mid = (h) => line(h).points[24][1];
  expect(mid(hinge(0))).toBeGreaterThan(12);
  expect(mid(hinge(0, { off: -12, lean: -0.6, loop: { bulge: [0, -1, 0] } }))).toBeLessThan(-12);
  for (const q of POSES) expect(line(hinge(q, { loop: { frame: "arm" } }))).toEqual(line(hinge(q)));
});

test("an axis pointing the other way turns the angle's sign with it", () => {
  const a = line(hinge(35)), b = line(hinge(35, { loop: { axis: [0, 0, -2], angle: -35 } }));
  expect(b.length).toBeCloseTo(a.length, 9);
  b.points.forEach((p, i) => expect(gap(p, a.points[i])).toBeLessThan(1e-9));
});

// --- a run of fixed stretches and crossings -----------------------------------------------

/** board → corner → c1, the loop, c2 → end, everything square but the loop's own lean. */
const whole = (q, cable) => {
  const d = def(q, { lean: 0, cable });
  d.ports = { board: { frame: "base", at: [-55, 42, 0], dir: [0, -1, 0] } };
  Object.assign(d.clips, { corner: { frame: "base", at: [-55, 12, 0] }, end: { frame: "arm", at: [60, 12, 0], dir: [1, 0, 0] } });
  d.runs.bus.path = ["board", "corner", "c1", d.runs.bus.path[1], "c2", "end"];
  return harness(d, frames(q));
};

test("fixed stretches and a crossing join into one line, no point twice", () => {
  const h = whole(25), l = line(h), { segments } = h.report().runs.bus;
  expect(segments.map((s) => [s.kind, s.from, s.to])).toEqual([["fixed", "board", "c1"], ["serviceLoop", "c1", "c2"], ["fixed", "c2", "end"]]);
  expect(l.length).toBeCloseTo(segments.reduce((s, x) => s + x.length, 0), 2);
  for (let i = 1; i < l.points.length; i++) expect(gap(l.points[i], l.points[i - 1])).toBeGreaterThan(1e-6);
  expect(l.limits.map((x) => x.what)).toEqual(["bend", "kink", "flip"]);
  expect(limitOf(h, "kink")).toMatchObject({ value: 0, ok: true }); // the loop adds none
});

test("the bend limit is the segment's nearest its own limit", () => {
  // the corner is always exactly at minBend; the loop has room to spare at 0°
  expect(line(whole(0, { minBend: 5, minBendMoving: 6 }))).toMatchObject({ minBend: 5, minBendLimit: 5, bendRatio: 2.5 });
  const h = whole(90, { minBend: 5, minBendMoving: 60 }), l = line(h);
  expect(l.minBendLimit).toBe(60);
  expect(l.minBend).toBeLessThan(60);
  expect(l.bendRatio).toBeCloseTo((2 * l.minBend) / 4, 9);
  expect(l.limits.filter((x) => x.what === "bend")).toEqual([{ what: "bend", value: l.minBend, limit: 60, unit: "mm", ok: false }]);
});

test("two points on one frame may have a crossing between them, and a lone clip may stand between two", () => {
  const d = def(0);
  d.clips.c2.frame = "base";
  expect(() => harness(d, frames(0))).not.toThrow();
  const two = def(0, { lean: 0 });
  two.clips.c3 = { frame: "arm", at: [75, 12, 0], dir: [1, 0, 0] };
  two.runs.bus.path.push(serviceLoop({ frame: "arm", center: [50, 0, 0], axis: [0, 0, 1], angle: 0, range: [-40, 40], bulge: [0, 1, 0] }), "c3");
  const h = harness(two, frames(0));
  expect(h.report().runs.bus).toMatchObject({ kink: null, segments: [{ to: "c2" }, { from: "c2", to: "c3" }] });
  expect(line(h).limits.map((l) => l.what)).toEqual(["bend", "flip"]);
});

test("every info call is plain JSON with a loop in it, and the core reads the line", () => {
  const h = whole(25);
  for (const call of ["lineInfo", "report", "handleInfo", "harnessInfo"]) expect(JSON.parse(JSON.stringify(h[call]())), call).toStrictEqual(h[call]());
  const crossing = h.harnessInfo().runs.bus.path[3];
  expect(crossing).toEqual({ crossing: "serviceLoop", frame: "base", center: [0, 0, 0], axis: [0, 0, 1], angle: 25, range: [-90, 90], bulge: [0, 1, 0] });
  crossing.range[0] = 7;
  expect(h.harnessInfo().runs.bus.path[3].range[0]).toBe(-90);
  expect(readLine({ w: h }, { name: "bus", on: "w", line: "bus" })).toMatchObject({ limits: line(h).limits, minBendLimit: line(h).minBendLimit });
});

test("a pose gives the same bits whatever was solved before it", async () => {
  const a = line(hinge(41.3, { lean: 0.61 }));
  vi.resetModules();
  const fresh = await import("../src/framework/domains/wiring/index.js");
  for (const q of [-90, 12.9, 77]) fresh.harness(def(q, { lean: 0.61 }), frames(q)); // the scan now comes from another pose
  expect(fresh.harness(def(41.3, { lean: 0.61 }), frames(41.3)).lineInfo().lines.bus).toEqual(a);
});

// --- refusals -----------------------------------------------------------------------------

test("a loop is flat: clips or dirs out of the hinge's plane are refused", () => {
  expect(thrown(() => hinge(0, { c2: { at: [25, 12, 1] } })).message)
    .toBe("harness: runs.bus.path[1]: the two clips are 1 mm apart along the hinge axis — a service loop is flat; move one of them");
  const tilted = (deg) => () => hinge(0, { lean: 0, c2: { dir: [Math.cos(deg * RAD), 0, Math.sin(deg * RAD)] } });
  expect(tilted(0.9)).not.toThrow();
  expect(thrown(tilted(2)).message).toBe('harness: runs.bus.path[1]: the dir of "c2" is 2° out of the hinge\'s plane — a service loop is flat; turn it square to the axis');
});

test.each([
  ["range", [90, -90]], ["range", [5, 5]], ["range", [0]], ["range", undefined], ["range", [0, Infinity]],
  ["axis", [0, 0, 0]], ["axis", "z"], ["bulge", [0, 0, 0]], ["center", undefined], ["angle", NaN], ["length", 0], ["frame", 3],
])("serviceLoop refuses %s: %j, and so does a harness given it as data", (field, value) => {
  const good = { center: [0, 0, 0], axis: [0, 0, 1], angle: 0, range: [-90, 90], bulge: [0, 1, 0] };
  const e = thrown(() => serviceLoop({ ...good, [field]: value }));
  expect(e.field).toBe(field);
  expect(e.message.startsWith(`serviceLoop: ${field}: `), e.message).toBe(true);
  const d = def(0);
  d.runs.bus.path[1] = { crossing: "serviceLoop", ...good, [field]: value };
  expect(thrown(() => harness(d, frames(0))).field).toBe(`runs.bus.path[1].${field}`);
});

test("a bulge along the chord or the axis picks no side", () => {
  for (const bulge of [[1, 0, 0], [0, 0, 1]]) expect(thrown(() => hinge(0, { loop: { bulge } })).field).toBe("runs.bus.path[1].bulge");
});

test("a hinge's frame must be one the harness has", () => {
  expect(thrown(() => hinge(0, { loop: { frame: "elbow" } })).field).toBe("runs.bus.path[1].frame");
});

test("a crossing needs a holding clip or a port at each end", () => {
  const e = thrown(() => hinge(0, { c2: { dir: undefined } }));
  expect(e.field).toBe("runs.bus.path[2]");
  expect(e.message).toBe('harness: runs.bus.path[2]: clip "c2" has no dir, so it is a bend point and does not hold the cable; a crossing must start and end at a clip with a dir');
  const path = (edit) => { const d = def(0), p = d.runs.bus.path; edit(p, p[1]); return thrown(() => harness(d, frames(0))).message; };
  expect(path((p) => p.shift())).toBe("harness: runs.bus.path[0]: a crossing cannot be first in a path; it runs between two clips");
  expect(path((p) => p.pop())).toBe("harness: runs.bus.path[1]: a crossing cannot be last in a path; it runs between two clips");
  expect(path((p, x) => p.splice(1, 0, x))).toBe("harness: runs.bus.path[2]: two crossings cannot follow each other; put a clip with a dir between them");
});

test("500 poses of one layout run in under a second", () => {
  const t0 = cpuMs();
  for (let i = 0; i < 500; i++) hinge(-90 + (180 * i) / 499, { lean: 0.55 });
  expect(cpuMs() - t0).toBeLessThan(1000);
});
