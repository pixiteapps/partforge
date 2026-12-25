// partforge/wiring's serviceLoop(): a flat loop of cable beside a hinge, one length for the
// joint's whole travel. The arrangement throughout: two arms about Z, a clip on each, off to
// the side the loop bulges.
import { beforeAll, describe, expect, test, vi } from "vitest";
import { harness, serviceLoop } from "../src/framework/domains/wiring/index.js";
import { limb } from "../src/framework/domains/kinematics/index.js";
import { readLine } from "../src/framework/lines/read.js";
import { bootManifoldKernel } from "../src/testing.js";
import { verify } from "../src/framework/oracle/verify.js";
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

test("a short loop that meets the limit is found though the longest tried does not", () => {
  const o = { arm: 29.13, off: -3.7, lean: -0.374, arm2: 34.11, off2: -2.2, lean2: -0.577, cable: { minBend: 20 }, loop: { range: [-9, 53], bulge: [0, -1, 0] } };
  const s = loop(hinge(0, o));
  expect(s.length).toBeLessThan(68);
  expect(s.over.minBend).toBeGreaterThanOrEqual(20);
  expect(loop(hinge(0, { ...o, loop: { ...o.loop, length: 190.6 } })).over.minBend).toBeLessThan(20);
  // only lengths from about 67 to 73 mm do, so the lengths tried must be closer than that
  for (const length of [65.5, 75]) expect(loop(hinge(0, { ...o, loop: { ...o.loop, length } })).over.minBend).toBeLessThan(20);
});

test("half a percent less cable would miss the limit", () => {
  for (const o of [{}, { lean: 0.3 }, { cable: { minBend: 8 } }, { arm2: 40, off2: 20 }]) {
    const { length, over } = loop(hinge(0, o)), limit = o.cable?.minBend ?? 5;
    expect(over.minBend).toBeGreaterThanOrEqual(limit);
    expect(loop(hinge(0, { ...o, loop: { length: length * 0.995 } })).over.minBend).toBeLessThan(limit);
  }
});

test("a pose the solver cannot read at its exact length is read a hair longer", () => {
  const o = { arm: 32.5, arm2: 23.3, off: 1.9, off2: 6.8, lean: -0.1, lean2: -1, loop: { length: 102 } };
  // this one is read a millionth longer, the next only a ten-thousandth
  const slow = { arm: 23.5, arm2: 31.8, off: 10.5, off2: 21.4, lean: -0.9, lean2: -0.1, loop: { length: 102 } };
  expect(line(hinge(6, slow)).minBend).toBeCloseTo((line(hinge(5.9, slow)).minBend + line(hinge(6.1, slow)).minBend) / 2, 1);
  expect(line(hinge(32, o)).minBend).toBeCloseTo((line(hinge(31.9, o)).minBend + line(hinge(32.1, o)).minBend) / 2, 1);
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

test("a wide range is scanned at least every 3°", () => {
  // The angle named is the scanned one nearest the farthest, -46.20°, so at most half a step off.
  // The range holds that angle once: a second turn's readings would fall between the first's.
  for (let k = 0; k < 6; k++) {
    const { message } = thrown(() => hinge(0, { arm2: 32, loop: { length: 40, range: [-404 + k, 309] } }));
    expect(Math.abs(Number(/at (-?[\d.]+)°/.exec(message)[1]) + 46.2), message).toBeLessThan(1.56);
  }
});

test("a pose outside the range is solved, marked, and refused when the loop does not reach", () => {
  const o = { loop: { range: [60, 90] } }, short = { loop: { range: [85, 90], length: 30 } };
  expect(loop(hinge(50, o))).toMatchObject({ inside: false, length: loop(hinge(75, o)).length });
  expect(limitOf(hinge(50, o), "range")).toEqual({ what: "range", value: 10, limit: 0, unit: "°", ok: false });
  expect(limitOf(hinge(75, o), "range")).toEqual({ what: "range", value: 0, limit: 0, unit: "°", ok: true });
  // rounding at an end of the range is not outside it
  expect([loop(hinge(60 - 1e-9, o)).inside, limitOf(hinge(60 - 1e-9, o), "range").ok]).toEqual([true, true]);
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

test("a loop that would hang on the far side at every angle is refused", () => {
  const e = thrown(() => hinge(0, { lean: -1.5, loop: { length: 58.8 } }));
  expect(e.field).toBe("runs.bus.path[1].bulge");
  expect(e.message).toBe('harness: runs.bus.path[1].bulge: "c1" and "c2" send the loop to the side away from bulge at every angle of its range — point each dir the way the cable travels, heading toward bulge at "c1" and coming back from it at "c2", or point bulge the other way');
  // on the wrong side at only some angles, it is a flip
  expect(limitOf(hinge(0, { lean: -1.5, loop: { length: 90 } }), "flip").ok).toBe(false);
  // and an automatic length is refused only when none hangs right
  expect(thrown(() => hinge(0, { lean: -1.5, loop: { range: [70, 90] } })).field).toBe("runs.bus.path[1].bulge");
});

test("an automatic length passes over the ones that hang on the far side", () => {
  // 58.8 mm meets the bend limit, but on the wrong side at every angle
  const { length, over } = loop(hinge(0, { lean: -1.5 }));
  expect(length).toBeGreaterThan(58.9);
  expect(length).toBeLessThan(62);
  expect(over.minBend).toBeGreaterThanOrEqual(5);
});

test("when no length meets the limit, one that hangs right is kept over a longer one that does not", () => {
  const o = { arm: 21.3, arm2: 18.6, off: 12.2, off2: 23.6, lean: 1, lean2: -1.4, cable: { minBend: 40 }, loop: { range: [52.4, 97.9] } };
  const h = hinge(60, o);
  expect(limitOf(h, "bend").ok).toBe(false);
  // the longest tried, 3 times the reach, hangs on the far side throughout
  expect(thrown(() => hinge(60, { ...o, loop: { ...o.loop, length: 120 } })).field).toBe("runs.bus.path[1].bulge");
});

test("ends that both point straight away from each other turn the way the bulge says", () => {
  const mid = (y) => line(hinge(0, { arm: 20, arm2: 20, off: 0, off2: 0, lean: Math.PI, loop: { range: [-40, 40], bulge: [0, y, 0] } })).points[24];
  expect(mid(1)[1]).toBeCloseTo(20.53, 1);
  expect(mid(-1)[1]).toBeCloseTo(-20.53, 1);
});

test("clips leaning with the bulge do not flip, and the limit says so", () => {
  for (const lean of [0.3, 0.6, 0.9]) {
    const h = hinge(0, { lean });
    expect(loop(h).flipAt).toBeNull();
    expect(limitOf(h, "flip")).toEqual({ what: "flip", value: 0, limit: 0, unit: "°", ok: true });
  }
});

test("a hair of the travel where the solver lands in another shape and comes back does not count", () => {
  // this loop flips once, at 60°, and at 71° alone the solver is back in the shape it had before
  const o = { arm: 14.4, arm2: 19.5, off: 12.8, off2: 19.3, lean: 0.4, lean2: -1.1 };
  const at = (q) => line(hinge(q, { ...o, loop: { length: 111.8, range: [43, 75] } })).minBend;
  expect(at(71)).toBeLessThan(6.1); // the pose itself is drawn as the solver gives it
  for (const q of [70, 72]) expect(at(q)).toBeGreaterThan(9);
  for (const hi of [75, 71]) { // in the middle of the range, and at its very end
    const s = loop(hinge(50, { ...o, loop: { length: 111.8, range: [43, hi] } }));
    expect(s.flipAt).toBeCloseTo(60.06, 1);
    expect(s.over.minBend).toBeGreaterThan(6.1);
    expect(s.over.at).toBeCloseTo(60.06, 1);
  }
  // past the flip there is no flip left to find, only a loop on the wrong side at every angle
  expect(thrown(() => hinge(65, { ...o, loop: { length: 111.8, range: [63, 79] } })).field).toBe("runs.bus.path[1].bulge");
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

// Which piece the hinge is on. The same hinge at the same angles, listed from either piece and
// with its center, axis and bulge written in different frames, is one loop: 25 and 32 mm arms.
/** `fixed` and `moving` name the clips' frames, `hingeOn` the loop's; `back` lists the path from the moving piece. */
const listed = (q, { back = false, fixed, moving = "arm", hingeOn, range = [-120, 120], bulge = [0, 1, 0], length, tree = { base: { at: [0, 0, 0] }, arm: { at: [0, 0, 0], rotate: { axis: "z", deg: q } } } } = {}) => {
  const sign = back ? -1 : 1, [c, s] = [Math.cos(0.6) * sign, Math.sin(0.6) * sign];
  const path = ["still", serviceLoop({ frame: hingeOn, center: [0, 0, 0], axis: [0, 0, 1], angle: back ? -q : q, range: back ? [-range[1], -range[0]] : range, bulge, length }), "turns"];
  return harness({
    cables: { bus: { d: 4, minBend: 5 } },
    clips: { still: { frame: fixed, at: [-25, 12, 0], dir: [c, s, 0] }, turns: { frame: moving, at: [32, 12, 0], dir: [c, -s, 0] } },
    runs: { bus: { cable: "bus", path: back ? path.reverse() : path } },
  }, tree);
};
const poses = ([lo, hi]) => Array.from({ length: 21 }, (_, i) => lo + ((hi - lo) * i) / 20);

test.each([[[-120, 120]], [[-130, 40]], [[-20, 110]]])("the loop is the same from every pose, whichever piece the path starts on: %j", (range) => {
  const want = loop(listed(0, { range }));
  for (const q of poses(range)) for (const [name, o] of Object.entries({
    "fixed first, no frame": {},
    "moving first, no frame": { back: true },
    "moving first, fixed on a base, the hinge on it too": { back: true, fixed: "base", hingeOn: "base" },
    "hinge in the arm's frame": { hingeOn: "arm" },
    "moving first, hinge in the arm's frame": { back: true, hingeOn: "arm" },
  })) {
    // written in the arm's frame, bulge is +Y of the arm at the middle of the range
    const bulge = o.hingeOn && o.hingeOn !== "base" ? undefined : [0, 1, 0], mid = ((range[0] + range[1]) / 2) * RAD;
    const got = loop(listed(q, { range, bulge: bulge ?? [Math.sin(mid), Math.cos(mid), 0], ...o }));
    expect(got.length, `${name} at ${q}`).toBeCloseTo(want.length, 6);
    if (want.flipAt == null) expect(got.flipAt, name).toBeNull();
    else expect(got.flipAt, name).toBeCloseTo(o.back ? -want.flipAt : want.flipAt, 1);
  }
});

// Where a frame hangs does not say what turns: both of these have the arm turning against the
// base, and in one the frame between them stands still while in the other the base turns too.
const turnZ = (deg) => ({ at: [0, 0, 0], rotate: { axis: "z", deg } });
const TREES = {
  "a still pivot between base and arm": (q) => ({ base: { at: [0, 0, 0] }, pivot: { parent: "base", at: [0, 0, 0] }, arm: { parent: "pivot", ...turnZ(q) } }),
  "a base that turns as well": (q) => ({ pivot: turnZ(-0.7 * q), base: turnZ(1.3 * q + 20), arm: { parent: "base", ...turnZ(q) } }),
};

test.each(Object.entries(TREES))("%s: the hinge is right on either clip's frame and refused on any other", (_, tree) => {
  const range = [-120, 120], want = loop(listed(0, { range }));
  for (const back of [false, true]) {
    for (const q of poses(range)) for (const hingeOn of ["base", "arm"]) {
      const got = loop(listed(q, { back, fixed: "base", hingeOn, range, tree: tree(q) }));
      expect(got.length, `${hingeOn} ${q}`).toBeCloseTo(want.length, 6);
      expect(back ? -got.flipAt : got.flipAt).toBeCloseTo(want.flipAt, 3);
    }
    for (const [hingeOn, where] of [["pivot", 'frame "pivot"'], [undefined, "part coordinates"]]) {
      const e = thrown(() => listed(30, { back, fixed: "base", hingeOn, range, tree: tree(30) }));
      expect(e.field).toBe("runs.bus.path[1].frame");
      const clips = back ? '"turns" is in frame "arm" and "still" in frame "base"' : '"still" is in frame "base" and "turns" in frame "arm"';
      expect(e.message).toBe(`harness: runs.bus.path[1].frame: the hinge is given in ${where}, but ${clips} — give center, axis and bulge in one of those two, and name it as serviceLoop's frame`);
    }
  }
});

test("part coordinates are the hinge's only when a clip is in them", () => {
  const tree = { lid: { at: [0, 0, 0] }, arm: turnZ(0) };
  expect(() => listed(0)).not.toThrow();
  expect(thrown(() => listed(0, { hingeOn: "lid", tree })).message).toContain('"still" is in part coordinates and "turns" in frame "arm" — ');
  expect(() => listed(0, { fixed: "arm", hingeOn: "arm" })).not.toThrow(); // both clips on one frame
});

test("a limb's own frames serve, the hinge on either segment", () => {
  const L = limb("arm", { toward: [1, 0, 0], bendToward: [0, 1, 0], joints: [{ name: "a", axis: "bend" }, { name: "b", axis: "bend" }], lengths: [30, 40] });
  // a joint's own frame has +Y along its segment and bends toward -Z
  const at = (bend, extra) => harness({
    cables: { bus: { d: 4, minBend: 5 } },
    clips: { c1: { frame: "arm.a", at: [0, 5, -12], dir: [0, Math.cos(0.6), -Math.sin(0.6)] }, c2: { frame: "arm.b", at: [0, 32, -12], dir: [0, Math.cos(0.6), Math.sin(0.6)] } },
    runs: { bus: { cable: "bus", path: ["c1", serviceLoop({ frame: "arm.a", center: [0, 30, 0], axis: [-1, 0, 0], angle: bend, range: [0, 60], bulge: [0, 0, -1], ...extra }), "c2"] } },
  }, L.pose({ bend: [20 + bend / 3, bend] }));
  const { length } = loop(at(0));
  for (const b of [0, 20, 33, 60]) for (const extra of [{}, { frame: "arm.b", center: [0, 0, 0] }]) expect(loop(at(b, extra)).length).toBeCloseTo(length, 6);
  expect(thrown(() => at(20, { frame: undefined })).field).toBe("runs.bus.path[1].frame");
});

// --- one cable, whichever end is listed first -----------------------------------------------

/** What a hinge gives, listed one way or the other: its loop, or the kind of refusal, with angles as the first listing has them. */
const outcome = (q, o, back) => {
  const d = def(q, o);
  if (back) {
    d.runs.bus.path.reverse();
    const x = d.runs.bus.path[1];
    d.runs.bus.path[1] = { ...x, angle: -x.angle, range: [-x.range[1], -x.range[0]] };
    for (const c of Object.values(d.clips)) c.dir = c.dir.map((v) => -v);
  }
  try {
    const h = harness(d, frames(q)), s = loop(h), sign = back ? -1 : 1, { points } = line(h);
    return { length: line(h).length, minBend: line(h).minBend, over: s.over.minBend, overAt: sign * s.over.at, flipAt: s.flipAt == null ? 1e3 : sign * s.flipAt, middle: points[24] };
  } catch (e) { return `${e.field} ${e.message.replace(/"c[12]"/g, "c").replace(/-?[\d.]+°/g, (a) => `${Math.abs(parseFloat(a))}°`)}`; }
};
const sameCable = (q, o, why) => {
  const [a, b] = [outcome(q, o, false), outcome(q, o, true)];
  if (typeof a === "string" || typeof b === "string") return void expect(b, why).toBe(a);
  for (const k of ["length", "minBend"]) expect(b[k], `${why} ${k}`).toBeCloseTo(a[k], 6);
  expect(Math.abs(b.over - a.over), `${why} over`).toBeLessThan(0.0015); // the report rounds it to 0.001
  for (const k of ["overAt", "flipAt"]) expect(Math.abs(b[k] - a[k]), `${why} ${k}`).toBeLessThan(0.0015);
  expect(gap(a.middle, b.middle), why).toBeLessThan(1e-6);
};

test("ends turned far from the chord give one loop from either end", () => {
  const o = { arm: 21.58, arm2: 11.14, off: -3.72, off2: 11.39, lean: 1.193, lean2: 1.128, cable: { minBend: 4.885 }, loop: { range: [-197.2, -129.5] } };
  expect(outcome(-150, o, false).length).toBeCloseTo(48.66, 1);
  sameCable(-150, o, "reviewer");
});

test("random hinges give one loop, or one refusal, from either end", () => {
  let seed = 20261225;
  const u = (a, b) => { seed = (seed * 16807) % 2147483647; return a + (seed / 2147483647) * (b - a); };
  for (let i = 0; i < 60; i++) {
    const lo = u(-200, 60), hi = lo + u(30, 220);
    const o = { arm: u(10, 40), arm2: u(10, 40), off: u(-15, 25), off2: u(-15, 25), lean: u(-1.5, 1.5), lean2: u(-1.5, 1.5), cable: { minBend: u(2, 14) }, loop: { range: [lo, hi], bulge: [0, i % 2 ? 1 : -1, 0], ...(i % 3 ? {} : { length: u(60, 200) }) } };
    sameCable(u(lo, hi), o, `${i} ${JSON.stringify(o)}`);
  }
});

test("a hinge with two arms alike, crossed by its own turn, is one loop from either end", () => {
  for (const q of [95, 113, 113.5, 114, 140]) for (const lean of [0, 0.8]) for (const length of [72, 120]) {
    sameCable(q, { off: 20, lean, loop: { length, range: [90, 150] } }, `${q} ${lean} ${length}`);
  }
});

test("a range past half a turn keeps one length, and the cable turns with the joint", () => {
  const range = [-200, 180], { length } = loop(listed(0, { range }));
  const turning = (q) => {
    const { points } = line(listed(q, { range }));
    const at = points.slice(1).map((p, i) => Math.atan2(p[1] - points[i][1], p[0] - points[i][0]));
    return at.slice(1).reduce((t, a, i) => { const d = a - at[i]; return t + d - 2 * Math.PI * Math.round(d / (2 * Math.PI)); }, 0);
  };
  for (const q of poses(range)) {
    expect(loop(listed(q, { range })).length).toBeCloseTo(length, 9);
    // the arrival turns with the joint, a degree for a degree; the ends' half segments are the slack
    expect(Math.abs(turning(q) - (q * RAD - 1.2)), String(q)).toBeLessThan(0.6);
  }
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
  expect(l.limits.map((x) => x.what)).toEqual(["bend", "kink", "flip", "range"]);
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
  expect(line(h).limits.map((l) => l.what)).toEqual(["bend", "flip", "range"]);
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

test("a range wider than two turns is refused", () => {
  const e = thrown(() => serviceLoop({ center: [0, 0, 0], axis: [0, 0, 1], angle: 0, range: [-400, 321], bulge: [0, 1, 0] }));
  expect(e.message).toBe("serviceLoop: range: must span at most 720°, got [-400,321]");
  expect(() => serviceLoop({ center: [0, 0, 0], axis: [0, 0, 1], angle: 0, range: [-400, 320], bulge: [0, 1, 0] })).not.toThrow();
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

// --- the joint goes further than the range says ---------------------------------------------

describe("a control and a sweep wider than the loop's range", () => {
  let k;
  beforeAll(async () => { k = await bootManifoldKernel(); });
  // This loop snaps over by 77° at 47.5°. `range` is what the author told serviceLoop.
  const snapping = (range) => {
    const la = -18.62 * RAD, lb = -59.05 * RAD;
    const wiring = (q) => harness({
      cables: { bus: { d: 4, minBend: 12 } },
      clips: {
        a: { at: [-25.435, -5.913, 0], dir: [Math.cos(la), -Math.sin(la), 0] },
        b: { frame: "arm", at: [55.488, -8.1, 0], dir: [Math.cos(lb), Math.sin(lb), 0] },
      },
      runs: { bus: { cable: "bus", path: ["a", serviceLoop({ center: [0, 0, 0], axis: [0, 0, 1], angle: q, range, bulge: [0, -1, 0], length: 97.634 }), "b"] } },
    }, { arm: { at: [0, 0, 0], rotate: { axis: "z", deg: q } } });
    return {
      meta: { title: "Hinge", units: "mm" },
      parameters: [{ id: "pose", title: "Pose", description: "The hinge.", controls: [{ key: "q", label: "Elbow", unit: "°", min: 0, max: 120, step: 1, description: "The elbow's angle." }] }],
      defaults: { q: 90 },
      derive: (p) => ({ wiring: wiring(p.q) }),
      parts: {
        post: { label: "Post", build: (kk) => kk.box({ min: [-100, -60, -50], max: [-90, -50, -45] }), views: { assembly: (s) => s } },
        arm: { label: "Arm", build: (kk) => kk.box({ min: [60, 20, 0], max: [65, 25, 5] }), views: { assembly: (s, p) => s.rotateZ(p.q) } },
      },
      views: { assembly: { label: "Assembly" } },
      lines: { bus: { on: "wiring" } },
      verify: { sweeps: { q: { param: "q" } }, expect: { _view: { lineLimits: 0, lineDrift: "<=0.01", lineContacts: 0, sweepContacts: 0 } } },
    };
  };
  const verified = (range) => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now());
    try { return verify(k, snapping(range), { view: "assembly", deadline: Infinity }); } finally { clock.mockRestore(); }
  };

  test("the flip the loop was never told about does not pass verify", () => {
    // told the whole travel, the loop names the flip itself
    const told = verified([0, 120]);
    expect(told.cases[0].checks.find((c) => c.metric === "lineLimits").note).toMatch(/^line "bus": flip 77(\.\d)?°, limit 0°/);
    // told less, it cannot, and says so
    const untold = verified([62.5, 120]);
    expect(untold.ok).toBe(false);
    expect(untold.cases[0].checks.find((c) => c.metric === "lineLimits"))
      .toMatchObject({ status: "fail", actual: 1, note: 'line "bus": 62.5° outside a joint\'s range (at 0)' });
  });
});
