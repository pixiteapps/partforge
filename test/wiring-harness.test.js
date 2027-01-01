// partforge/wiring's harness(): cables routed by name through ports and clips, here the runs
// that stay on one piece (straight legs with a fillet at each corner). The crossings between
// pieces have files of their own.
import { expect, test } from "vitest";
import { harness } from "../src/framework/domains/wiring/index.js";
import { filletPolyline } from "../src/framework/domains/wiring/fixed.js";
import { limb } from "../src/framework/domains/kinematics/index.js";
import { readLine } from "../src/framework/lines/read.js";

const BUS = { d: 4, minBend: 5 };
const X = [1, 0, 0], Y = [0, 1, 0];
const dirAt = (deg) => [Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180), 0];
const gap = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const pathLength = (pts) => pts.slice(1).reduce((s, q, i) => s + gap(q, pts[i]), 0);

/** One run named "bus" through the clips given as `{ name: at | clip }`, in order. */
const through = (clips, { cable = BUS, frames, ...def } = {}) => harness({
  cables: { bus: cable },
  clips: Object.fromEntries(Object.entries(clips).map(([n, c]) => [n, Array.isArray(c) ? { at: c } : c])),
  runs: { bus: { cable: "bus", path: Object.keys(clips) } },
  ...def,
}, frames);
const line = (h, name = "bus") => h.lineInfo().lines[name];
const limitOf = (h, what, name = "bus") => line(h, name).limits.find((l) => l.what === what);

/** The SpecError `fn` throws. */
function thrown(fn) {
  try { fn(); } catch (e) { expect(e.code, e.message).toBe("SPEC"); return e; }
  throw new Error("nothing was thrown");
}

// --- the shape of a run -------------------------------------------------------------------

test("an L of 30 and 40 is two legs and a fillet at the cable's own limit", () => {
  const h = through({ c0: [0, 0, 0], c1: [30, 0, 0], c2: [30, 40, 0] });
  const l = line(h);
  expect(l.length).toBeCloseTo(70 - 2 * 5 + (5 * Math.PI) / 2, 6);
  expect(l).toMatchObject({ mode: "slack", d: 4, closed: false, minBend: 5, minBendLimit: 5, bendRatio: 2.5 });
  expect(l.limits).toEqual([{ what: "bend", value: 5, limit: 5, unit: "mm", ok: true }]);
  expect(l.points[0]).toEqual([0, 0, 0]);
  expect(l.points.at(-1)).toEqual([30, 40, 0]);
  // every arc point sits on the fillet's circle, no more than 10° from the next
  const arc = l.points.slice(1, -1);
  for (const q of arc) expect(gap(q, [25, 5, 0])).toBeCloseTo(5, 9);
  for (let i = 1; i < arc.length; i++) expect(gap(arc[i], arc[i - 1])).toBeLessThanOrEqual(2 * 5 * Math.sin((5 * Math.PI) / 180) + 1e-9);
  expect(pathLength(l.points)).toBeLessThan(l.length);
  expect(pathLength(l.points)).toBeGreaterThan(l.length * 0.999);
});

test("a straight run has no bend: null, never Infinity, and no bend limit", () => {
  const h = through({ c0: [0, 0, 0], c1: [10, 0, 0], c2: [30, 0, 0] });
  expect(line(h)).toMatchObject({ length: 30, minBend: null, bendRatio: null, limits: [] });
  expect(h.report().runs.bus).toMatchObject({ length: 30, minBend: null, limits: [] });
});

test("a corner whose legs are too short for the bend throws, naming the clip and the room it has", () => {
  const e = thrown(() => through({ c0: [0, 0, 0], c1: [3, 0, 0], c2: [3, 40, 0] }));
  expect(e.message).toBe('harness: runs.bus.path[1]: a 5 mm bend does not fit at clip "c1" (it needs 5 mm of straight on each side, and has 3)');
  expect(e.field).toBe("runs.bus.path[1]");
});

test("two corners sharing a leg share its length", () => {
  const u = (w) => through({ c0: [0, 20, 0], c1: [0, 0, 0], c2: [w, 0, 0], c3: [w, 20, 0] });
  const l = line(u(10));
  expect(l.length).toBeCloseTo(15 + 15 + 5 * Math.PI, 6);
  // the two fillets meet at the middle of the leg, which is one point there and not two
  for (let i = 1; i < l.points.length; i++) expect(gap(l.points[i], l.points[i - 1])).toBeGreaterThan(1e-6);
  expect(thrown(() => u(8)).message).toBe('harness: runs.bus.path[1]: a 5 mm bend does not fit at clip "c1" (it needs 5 mm of straight on each side, and has 3)');
});

test("the corner at fault is the one named, whatever its neighbour takes", () => {
  const c = (end) => () => through({ c0: [0, 30, 0], c1: [0, 0, 0], c2: [30, 0, 0], c3: end });
  expect(thrown(c([5, 0, 0])).message).toBe('harness: runs.bus.path[2]: the run doubles back on itself at clip "c2"');
  const needs = Math.round(5 * Math.tan((Math.PI - Math.atan2(4, 30)) / 2) * 1000) / 1000;
  expect(thrown(c([0, 4, 0])).message).toBe(`harness: runs.bus.path[2]: a 5 mm bend does not fit at clip "c2" (it needs ${needs} mm of straight on each side, and has 30)`);
});

test("a turn of rounding size is not a bend", () => {
  expect(line(through({ c0: [0, 0, 0], c1: [100, 0, 0], c2: [200, 0.005, 0] })).minBend).toBeNull();
  expect(line(through({ c0: [0, 0, 0], c1: [100, 0, 0], c2: [200, 0.05, 0] })).minBend).toBe(5);
});

test("a run that doubles back, or stands still, throws", () => {
  expect(thrown(() => through({ c0: [0, 0, 0], c1: [30, 0, 0], c2: [10, 0, 0] })).message)
    .toBe('harness: runs.bus.path[1]: the run doubles back on itself at clip "c1"');
  expect(thrown(() => through({ c0: [0, 0, 0], c1: [0, 0, 0] })).message)
    .toBe('harness: runs.bus.path[1]: "c1" is at the same place as "c0"');
});

test("filletPolyline keeps its end points and gives null for a straight line", () => {
  expect(filletPolyline([[0, 0, 0], [7, 0, 0]], 5)).toEqual({ points: [[0, 0, 0], [7, 0, 0]], length: 7, minRadius: null });
  const { points, minRadius } = filletPolyline([[5, 0, 0], [0, 0, 0], [0, 0, 5]], 5);
  expect(minRadius).toBe(5);
  expect(points[0]).toEqual([5, 0, 0]);
  expect(points.at(-1)).toEqual([0, 0, 5]);
  expect(points).toHaveLength(10); // 90° in 10° steps, and no doubled point where the arc uses up a leg
});

// --- kink ---------------------------------------------------------------------------------

/** The kink of a clip with `dir` between two legs, the path listed both ways round. */
const kinkBothWays = (from, dir, to) => {
  const clips = { c0: { at: from }, c1: { at: [30, 0, 0], dir }, c2: { at: to } };
  return [["c0", "c1", "c2"], ["c2", "c1", "c0"]].map((path) =>
    limitOf(harness({ cables: { bus: BUS }, clips, runs: { bus: { cable: "bus", path } } }), "kink"));
};

test("a holding clip off a straight cable is a kink, the same with the path reversed: 20° fails, 3° is ok", () => {
  for (const flip of [0, 180]) { // a clip is a hole: its dir may point either way
    for (const k of kinkBothWays([0, 0, 0], dirAt(20 + flip), [60, 0, 0])) expect(k).toEqual({ what: "kink", value: 20, limit: 5, unit: "°", ok: false });
    for (const k of kinkBothWays([0, 0, 0], dirAt(3 + flip), [60, 0, 0])) expect(k).toEqual({ what: "kink", value: 3, limit: 5, unit: "°", ok: true });
    for (const k of kinkBothWays([0, 0, 0], dirAt(5 + flip), [60, 0, 0])) expect(k.ok).toBe(true);
  }
});

test("a holding clip at a corner reads the worse of its two legs, the same with the path reversed", () => {
  for (const [dir, value] of [[X, 90], [Y, 90], [dirAt(45), 45], [dirAt(225), 45], [dirAt(20), 70]]) {
    for (const k of kinkBothWays([0, 0, 0], dir, [30, 40, 0])) expect(k).toMatchObject({ value, ok: false });
  }
});

test("a point with no dir is a bend point: no kink, and its handle is at the corner", () => {
  const h = through({ c0: [0, 0, 0], c1: [30, 0, 0], c2: [30, 40, 0] });
  expect(limitOf(h, "kink")).toBeUndefined();
  expect(h.handleInfo().points.c1).toEqual([30, 0, 0]);
  // the cable passes r (sec 45° - 1) inside the corner; the nearest sample is up to 5° round from there
  const miss = Math.min(...line(h).points.map((q) => gap(q, [30, 0, 0])));
  expect(miss).toBeGreaterThanOrEqual(5 * (Math.SQRT2 - 1) - 1e-9);
  expect(miss).toBeLessThan(2.2);
});

test("a port's dir points out along its cable, at either end of a run, and is never read reversed", () => {
  const board = (dir) => ({ ports: { board: { at: [0, 0, 0], dir } }, clips: { c1: { at: [30, 0, 0] } } });
  const h = (dir, path) => harness({ cables: { bus: BUS }, ...board(dir), runs: { bus: { cable: "bus", path } } });
  expect(limitOf(h(X, ["board", "c1"]), "kink")).toMatchObject({ value: 0, ok: true });
  expect(limitOf(h(X, ["c1", "board"]), "kink")).toMatchObject({ value: 0, ok: true });
  expect(limitOf(h([-1, 0, 0], ["board", "c1"]), "kink")).toMatchObject({ value: 180, ok: false });
  expect(limitOf(h([-1, 0, 0], ["c1", "board"]), "kink")).toMatchObject({ value: 180, ok: false });
});

test("a run has one kink limit, its worst point's, and the report names the point", () => {
  const h = through({ c0: { at: [0, 0, 0], dir: dirAt(2) }, c1: { at: [30, 0, 0], dir: dirAt(20) }, c2: { at: [60, 0, 0], dir: dirAt(8) } });
  expect(line(h).limits.map((l) => l.what)).toEqual(["kink"]);
  expect(h.report().runs.bus.kink).toEqual({ at: "c1", angle: 20 });
  expect(through({ c0: [0, 0, 0], c1: [30, 0, 0] }).report().runs.bus.kink).toBeNull();
});

// --- frames -------------------------------------------------------------------------------

const ARM = limb("arm", { toward: [0, 1, 0], bendToward: [0, 0, -1], joints: [{ name: "shoulder", axis: "bend" }, { name: "elbow", axis: "bend" }], lengths: [60, 50] });
const onArm = (frames, frame = "arm.shoulder") => through({
  c0: { frame, at: [0, 5, 8] }, c1: { frame, at: [0, 30, 8], dir: Y }, c2: { frame, at: [10, 30, 8] },
}, { frames });

test("a limb's joint moves the run that rides on it, and its length never changes", () => {
  const rest = line(onArm(ARM.pose({})));
  expect(rest.points[0]).toEqual([0, 5, 8]);
  for (const bend of [13, 47.3, 90]) {
    const l = line(onArm(ARM.pose({ bend: [bend, 0] })));
    expect(gap(l.points[0], rest.points[0])).toBeGreaterThan(1);
    expect(l.length).toBe(rest.length);
    expect(l.limits).toEqual(rest.limits);
  }
});

test("frames come as an object, a posed limb, or a list of them", () => {
  const base = { base: { at: [0, 0, 20] } };
  const child = limb("arm", { parent: "base", toward: [0, 1, 0], bendToward: [0, 0, -1], joints: ["shoulder"], lengths: [60] });
  const h = onArm([base, child.pose({ bend: [0] }, base)]);
  expect(line(h).points[0]).toEqual([0, 5, 28]);
  expect(line(onArm({ plate: { at: [100, 0, 0] } }, "plate")).points[0]).toEqual([100, 5, 8]);
});

test("two consecutive points on different pieces need a crossing", () => {
  const h = () => through({ c0: [0, 0, 0], c1: [10, 0, 0], c2: { frame: "arm.elbow", at: [0, 0, 0] } }, { frames: ARM.pose({}) });
  expect(thrown(h).message).toBe('harness: runs.bus.path[2]: "c2" rides on frame "arm.elbow" and "c1" on the part — put a crossing (serviceLoop, throughBore, wrap) between them');
});

test("a crossing nobody has written is refused by its kind", () => {
  const h = () => harness({ cables: { bus: BUS }, clips: { a: { at: [0, 0, 0] }, b: { at: [9, 0, 0] } }, runs: { bus: { cable: "bus", path: ["a", { crossing: "zipline" }, "b"] } } });
  expect(thrown(h).message).toBe('harness: runs.bus.path[1]: unknown crossing "zipline"');
});

// --- refusals -----------------------------------------------------------------------------

const good = () => ({
  cables: { bus: { ...BUS } },
  ports: { board: { at: [0, 0, 0], dir: [1, 0, 0] } },
  clips: { c1: { at: [30, 0, 0] } },
  runs: { bus: { cable: "bus", path: ["board", "c1"] } },
});

test.each([
  ["an unknown cable", (d) => { d.runs.bus.cable = "usb"; }, "runs.bus.cable"],
  ["an unknown point", (d) => { d.runs.bus.path[1] = "c9"; }, "runs.bus.path[1]"],
  ["an unknown frame", (d) => { d.clips.c1.frame = "arm.elbow"; }, "clips.c1.frame"],
  ["a path of one point", (d) => { d.runs.bus.path.pop(); }, "runs.bus.path"],
  ["a path that is no list", (d) => { d.runs.bus.path = "board"; }, "runs.bus.path"],
  ["a number in a path", (d) => { d.runs.bus.path[1] = 4; }, "runs.bus.path[1]"],
  ["a cable's name with a dot", (d) => { d.cables["a.b"] = BUS; }, "cables.a.b"],
  ["a port's name with a dot", (d) => { d.ports["a.b"] = d.ports.board; }, "ports.a.b"],
  ["a clip's name with a dot", (d) => { d.clips["a.b"] = d.clips.c1; }, "clips.a.b"],
  ["a run's name with a dot", (d) => { d.runs["a.b"] = d.runs.bus; }, "runs.a.b"],
  ["a port and a clip of one name", (d) => { d.clips.board = { at: [1, 1, 1] }; }, "clips.board"],
  ["a zero d", (d) => { d.cables.bus.d = 0; }, "cables.bus.d"],
  ["a missing minBend", (d) => { delete d.cables.bus.minBend; }, "cables.bus.minBend"],
  ["a negative minBendMoving", (d) => { d.cables.bus.minBendMoving = -1; }, "cables.bus.minBendMoving"],
  ["a zero maxTwist", (d) => { d.cables.bus.maxTwist = 0; }, "cables.bus.maxTwist"],
  ["a port with no dir", (d) => { delete d.ports.board.dir; }, "ports.board.dir"],
  ["a zero dir", (d) => { d.clips.c1.dir = [0, 0, 0]; }, "clips.c1.dir"],
  ["a bad at", (d) => { d.clips.c1.at = [1, 2]; }, "clips.c1.at"],
  ["a zero access", (d) => { d.ports.board.access = 0; }, "ports.board.access"],
  ["a port in the middle of a run", (d) => { d.clips.c0 = { at: [-9, 0, 0] }; d.runs.bus.path.unshift("c0"); }, "runs.bus.path[1]"],
  ["a minBend tighter than the cable is thick", (d) => { d.cables.bus.minBend = 1.9; }, "cables.bus.minBend"],
  ["a minBendMoving tighter than the cable is thick", (d) => { d.cables.bus.minBendMoving = 1.9; }, "cables.bus.minBendMoving"],
  ["a run too long for numbers", (d) => { d.clips.c1.at = [1.7e308, 1.7e308, 0]; }, "runs.bus"],
  ["a bend ratio too large for numbers", (d) => { d.cables.bus.d = 1e-320; d.clips.c2 = { at: [30, 40, 0] }; d.runs.bus.path.push("c2"); }, "runs.bus"],
  ["a run called __proto__", (d) => { Object.defineProperty(d.runs, "__proto__", { value: d.runs.bus, enumerable: true }); }, "runs.__proto__"],
  ["no cables", (d) => { delete d.cables; }, "cables"],
  ["no runs", (d) => { delete d.runs; }, "runs"],
])("%s throws a SpecError naming the field", (_, edit, field) => {
  const def = good();
  expect(() => harness(def)).not.toThrow();
  edit(def);
  const e = thrown(() => harness(def));
  expect(e.field).toBe(field);
  expect(e.message.startsWith(`harness: ${field}: `), e.message).toBe(true);
});

test("a frame that does not resolve, or is not numbers, is refused as the harness's", () => {
  expect(thrown(() => harness(good(), { a: { parent: "b", at: [0, 0, 0] } })).message).toBe('harness: frames.a.parent: unknown frame "b"');
  const def = good();
  def.clips.c1.frame = "a";
  expect(thrown(() => harness(def, { a: { at: [0, NaN, 0] } })).message).toMatch(/^harness: clips\.c1\.frame: frame "a" /);
  expect(thrown(() => harness(good(), "arm")).field).toBe("frames");
});

test("a frame's own mistake is named by its frame", () => {
  const e = (frames) => { const { message, field } = thrown(() => harness(good(), frames)); return { message, field }; };
  expect(e({ a: { parent: "b", at: [0, 0, 0] } }).field).toBe("frames.a.parent");
  expect(e({ ok: { at: [0, 0, 0] }, a: { at: [0, 0, 0], rotate: { axis: "q", deg: 5 } } })).toEqual({ message: 'harness: frames.a: unknown axis "q"', field: "frames.a" });
  expect(e({ a: 5 })).toEqual({ message: "harness: frames.a: must be { parent?, at, rotate? }, got 5", field: "frames.a" });
});

test("a number that is not one is printed as it is", () => {
  const def = good();
  def.cables.bus.d = NaN;
  expect(thrown(() => harness(def)).message).toBe("harness: cables.bus.d: must be a positive number, got NaN");
  def.cables.bus.d = 4;
  def.clips.c1.at = [1, NaN, -Infinity];
  expect(thrown(() => harness(def)).message).toBe("harness: clips.c1.at: must be [x, y, z] numbers, got [1,NaN,-Infinity]");
});

test("a very long dir still has a direction", () => {
  const def = good();
  def.ports.board.dir = [1.7e308, 1.7e308, 0];
  expect(harness(def).report().runs.bus.kink).toEqual({ at: "board", angle: 45 });
});

test("a port used by two runs is allowed", () => {
  const def = good();
  def.runs.aux = { cable: "bus", path: ["c1", "board"] };
  expect(Object.keys(harness(def).lineInfo().lines)).toEqual(["bus", "aux"]);
});

// --- plain data ---------------------------------------------------------------------------

test("all four info calls survive a JSON round trip, and are fresh each time", () => {
  const h = harness({
    cables: { bus: { d: 4, minBend: 5, minBendMoving: 20, maxTwist: 300 } },
    ports: { board: { frame: "arm.shoulder", at: [-0, 0, 0], dir: [0, 2, -0], access: 25 }, aux: { at: [0, 0, 0], dir: [-1, -0, 0] } },
    clips: { c1: { frame: "arm.shoulder", at: [0, 20, 0], dir: Y }, c2: { frame: "arm.shoulder", at: [0, 20, 20] }, c3: { at: [-10, 0, 0] } },
    runs: { bus: { cable: "bus", path: ["board", "c1", "c2"] }, flat: { cable: "bus", path: ["aux", "c3"] } },
  }, ARM.pose({ bend: [180, 0] }));
  for (const call of ["lineInfo", "report", "handleInfo", "harnessInfo"]) {
    const out = h[call]();
    expect(JSON.parse(JSON.stringify(out)), call).toStrictEqual(out);
    expect(h[call](), call).not.toBe(out);
  }
  const pts = line(h).points;
  pts[0][0] = 99;
  expect(line(h).points[0][0]).not.toBe(99);
});

test("harnessInfo carries the ports and paths as declared, handleInfo each point where it is", () => {
  const def = good();
  def.ports.board = { frame: "arm.elbow", at: [0, 1, 0], dir: [0, 2, 0], access: 25 };
  def.clips.c1 = { frame: "arm.elbow", at: [0, 31, 0] };
  const h = harness(def, ARM.pose({}));
  expect(h.harnessInfo()).toEqual({
    kind: "partforge.harness",
    ports: { board: { frame: "arm.elbow", at: [0, 1, 0], dir: [0, 1, 0], access: 25, accessD: null } },
    runs: { bus: { cable: "bus", path: ["board", "c1"] } },
  });
  expect(h.handleInfo()).toEqual({ kind: "partforge.points", points: { board: [0, 61, 0], c1: [0, 91, 0] }, axes: {}, lines: [] });
});

test("the report and the core's own line reader agree with lineInfo", () => {
  const h = through({ c0: [0, 0, 0], c1: { at: [10, 0, 0], dir: X }, c2: [30, 0, 0], c3: [30, 40, 0] });
  expect(h.report().runs.bus).toEqual({
    cable: "bus", length: 67.854, minBend: 5,
    segments: [{ kind: "fixed", from: "c0", to: "c3", length: 67.854, minBend: 5 }],
    kink: { at: "c1", angle: 0 },
    limits: line(h).limits,
  });
  const read = readLine({ wiring: h }, { name: "bus", on: "wiring", line: "bus" });
  expect(read).toMatchObject({ mode: "slack", length: line(h).length, minBend: 5, minBendLimit: 5, limits: line(h).limits });
});
