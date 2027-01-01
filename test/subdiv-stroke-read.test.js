import { describe, expect, it } from "vitest";
import { createCage } from "../src/framework/geometry/subdiv/cage.js";
import { readStrokes, strokeAmounts, strokeShapeKey, strokedKey, strokedSolidKey } from "../src/framework/geometry/subdiv/stroke-read.js";

const box = (size = [20, 20, 20], segs = [2, 2, 2]) => createCage({ box: { size, segs } });
const built = box().snapshot();
const LINE = [[0, 0, 0], [5, 0, 0], [10, 0, 0]];
const fold = (over) => ({ kind: "fold", path: LINE, width: 2, depth: 1, ...over });
const soft = (over) => ({ kind: "soft", path: LINE, width: 6, height: 2, ...over });
const panel = (over) => ({ kind: "panel", path: [[0, 0, 0], [5, 0, 0], [5, 5, 0]], height: 0.4, ...over });
const without = (stroke, field) => { const { [field]: _, ...rest } = stroke; return rest; };

const read = (detail, on) => readStrokes(on === undefined ? { detail } : { detail, on }, built);
const one = (stroke) => read([stroke]).strokes[0];
// The error for a bad third stroke, less its "subdiv: detail[2] " start (which must be there).
const complaint = (stroke) => {
  let message;
  try { read([fold(), soft(), stroke]); } catch (err) { message = err.message; }
  expect(message).toMatch(/^subdiv: detail\[2\] /);
  return message.slice("subdiv: detail[2] ".length);
};

describe("what counts as no strokes", () => {
  it("is null for no options, no detail and an empty list", () => {
    for (const options of [undefined, null, {}, { detail: undefined }, { detail: null }, { detail: [] }])
      expect(readStrokes(options, built)).toBeNull();
    expect(read([], box())).toBeNull();   // a slider may empty the list and leave `on` in place
  });
});

describe("the lowered strokes", () => {
  it("fills in each kind's defaults", () => {
    const { on, strokes } = read([fold(), soft(), panel()]);
    expect(on).toBeNull();
    expect(strokes).toEqual([
      { kind: "fold", name: "detail[0]", path: LINE, from: null, width: 2, amount: 1, rim: 0.35, edge: null, fade: 0.4, wobble: 0 },
      { kind: "soft", name: "detail[1]", path: LINE, from: null, width: 6, amount: 2, rim: 0, edge: null, fade: 0.4, wobble: 0 },
      { kind: "panel", name: "detail[2]", path: panel().path, from: null, width: null, amount: 0.4, rim: 0, edge: 0.35, fade: 0, wobble: 0 },
    ]);
  });

  it("keeps what is given, at the ends of each range too", () => {
    expect(one(fold({ name: "knuckle", rim: 1, fade: 0.5, wobble: 1, depth: 0 }))).toMatchObject({ name: "knuckle", rim: 1, fade: 0.5, wobble: 1, amount: 0 });
    expect(one(fold({ rim: 0, fade: 0, wobble: 0 }))).toMatchObject({ rim: 0, fade: 0, wobble: 0 });
    expect(one(soft({ height: -3 })).amount).toBe(-3);
    expect(one(panel({ height: -1, edge: 0.1 }))).toMatchObject({ amount: -1, edge: 0.1 });
    expect(one(fold({ from: undefined, name: undefined, rim: undefined }))).toEqual(one(fold()));
  });

  it("takes a side as an axis name or a vector, and gives a unit vector", () => {
    const sides = { "+x": [1, 0, 0], "-x": [-1, 0, 0], "+y": [0, 1, 0], "-y": [0, -1, 0], "+z": [0, 0, 1], "-z": [0, 0, -1] };
    for (const [name, unit] of Object.entries(sides)) {
      expect(one(fold({ from: name })).from).toEqual(unit);
      expect(one(fold({ from: unit.map((c) => 7 * c) })).from).toEqual(unit);
    }
    const [x, y, z] = one(fold({ from: [3, 0, -4] })).from;
    expect([x, y, z]).toEqual([expect.closeTo(0.6, 12), 0, expect.closeTo(-0.8, 12)]);
    expect(one(fold({ from: [0, 1e-200, 0] })).from).toEqual([0, 1, 0]);
    expect(one(fold({ from: [1e200, 0, 0] })).from).toEqual([1, 0, 0]);
  });

  it("lets a line come back to a point it has left", () => {
    expect(one(fold({ path: [...LINE, [5, 5, 0], LINE[0]] })).path).toHaveLength(5);
  });

  it("shares nothing with the author's objects, and changes none of them", () => {
    const stroke = fold({ path: LINE.map((p) => [...p]), from: [0, 0, 2] }), detail = [stroke], on = box();
    const before = structuredClone(detail);
    const lowered = read(detail, on), kept = structuredClone(lowered);
    expect(detail).toEqual(before);
    stroke.path[0][0] = 99; stroke.path.push([1, 2, 3]); stroke.from[0] = 5; detail.push(soft());
    on.move("+z:0,0", 3);
    expect(lowered).toEqual(kept);
  });

  it("holds `on` as its snapshot", () => {
    const on = box([30, 20, 20]);
    expect(read([fold()], on).on).toEqual(on.snapshot());
  });

  it("takes 500 strokes and no more", () => {
    expect(read(Array.from({ length: 500 }, () => fold())).strokes).toHaveLength(500);
    expect(() => read(Array.from({ length: 501 }, () => fold()))).toThrow("subdiv: detail has 501 strokes, and a body takes at most 500");
  });
});

describe("a bad stroke is named, with what was given and what is allowed", () => {
  it("not a stroke, or an unknown kind", () => {
    expect(complaint(null)).toBe("must be a stroke, { kind, path, … }, not null");
    expect(complaint([1, 2])).toBe("must be a stroke, { kind, path, … }, not [1,2]");
    expect(complaint(fold({ kind: "ridge" }))).toBe('kind must be "fold", "soft" or "panel", not "ridge"');
    expect(complaint(fold({ kind: "constructor" }))).toMatch(/^kind must be/);
    expect(complaint(without(fold(), "kind"))).toBe('kind is missing: give "fold", "soft" or "panel"');
  });

  it("a hole in the list", () => {
    // eslint-disable-next-line no-sparse-arrays
    expect(() => read([fold(), , fold()])).toThrow("subdiv: detail[1] must be a stroke, { kind, path, … }, not undefined");
  });

  it("an unknown key, with the keys its kind takes", () => {
    expect(complaint(fold({ hight: 1 }))).toBe('has unknown key "hight" — a fold takes path, width, depth, rim, from, fade, wobble and name');
    expect(complaint(soft({ depth: 1 }))).toBe('has unknown key "depth" — a soft stroke takes path, width, height, from, fade, wobble and name');
    for (const key of ["fade", "wobble", "width"])
      expect(complaint(panel({ [key]: 0.2 }))).toBe(`has unknown key "${key}" — a panel takes path, height, edge, from and name`);
  });

  it("a missing field", () => {
    expect(complaint(without(fold(), "width"))).toBe("width is missing: a fold needs path, width and depth");
    expect(complaint(without(fold(), "depth"))).toBe("depth is missing: a fold needs path, width and depth");
    expect(complaint(without(soft(), "height"))).toBe("height is missing: a soft stroke needs path, width and height");
    expect(complaint(without(panel(), "height"))).toBe("height is missing: a panel needs path and height");
    expect(complaint(without(panel(), "path"))).toBe("path is missing: a panel needs path and height");
  });

  it("a number that is not finite, or not a number", () => {
    expect(complaint(fold({ width: NaN }))).toBe("width must be a number of mm above 0, not NaN");
    expect(complaint(fold({ depth: Infinity }))).toBe("depth must be a number of mm, 0 or more, not Infinity");
    expect(complaint(soft({ height: "2" }))).toBe('height must be a number of mm (negative goes into the body), not "2"');
    expect(complaint(soft({ height: null }))).toMatch(/^height must be .*, not null$/);
    expect(complaint(fold({ rim: NaN }))).toBe("rim must be a number from 0 to 1, not NaN");
  });

  it("a size or share out of range", () => {
    expect(complaint(fold({ width: 0 }))).toBe("width must be a number of mm above 0, not 0");
    expect(complaint(soft({ width: -1 }))).toBe("width must be a number of mm above 0, not -1");
    expect(complaint(panel({ edge: 0 }))).toBe("edge must be a number of mm above 0, not 0");
    expect(complaint(fold({ depth: -1 }))).toBe("depth must be a number of mm, 0 or more, not -1 — a fold only cuts in: use a soft stroke or a negative height");
    expect(complaint(fold({ rim: 1.1 }))).toBe("rim must be a number from 0 to 1, not 1.1");
    expect(complaint(fold({ rim: -0.1 }))).toMatch(/^rim must be/);
    expect(complaint(soft({ fade: 0.6 }))).toBe("fade must be a number from 0 to 0.5, not 0.6");
    expect(complaint(soft({ fade: -0.1 }))).toMatch(/^fade must be/);
    expect(complaint(fold({ wobble: 2 }))).toBe("wobble must be a number from 0 to 1, not 2");
    expect(complaint(fold({ wobble: -1 }))).toMatch(/^wobble must be/);
  });

  it("a path that is too short, holds a bad point, or repeats one", () => {
    expect(complaint(fold({ path: "x" }))).toBe('path must be a list of [x, y, z] points, not "x"');
    expect(complaint(fold({ path: [] }))).toBe("path needs 2 or more points, not 0");
    expect(complaint(fold({ path: [[0, 0, 0]] }))).toBe("path needs 2 or more points, not 1");
    expect(complaint(panel({ path: LINE.slice(0, 2) }))).toBe("path needs 3 or more points, not 2");
    expect(complaint(fold({ path: [[0, 0, 0], [1, NaN, 0]] }))).toBe("path[1] must be [x, y, z] in finite numbers, not [1,NaN,0]");
    expect(complaint(fold({ path: [[0, 0], [1, 0, 0]] }))).toBe("path[0] must be [x, y, z] in finite numbers, not [0,0]");
    // eslint-disable-next-line no-sparse-arrays
    expect(complaint(fold({ path: [[0, 0, 0], [1, , 0]] }))).toMatch(/^path\[1\] must be/);
    expect(complaint(fold({ path: [[0, 0, 0], [1, 2, 3], [1, 2, 3]] }))).toBe("path[1] and path[2] are the same point, [1,2,3]: leave one out");
  });

  it("a panel's path that closes itself, even to within rounding", () => {
    const ring = Array.from({ length: 9 }, (_, i) => [5 * Math.cos((i * Math.PI) / 4), 5 * Math.sin((i * Math.PI) / 4), 0]);
    expect(ring[8]).not.toEqual(ring[0]);
    expect(complaint(panel({ path: ring }))).toBe("path[8] is the same point as path[0]: leave it out, a panel's path closes itself");
    expect(complaint(panel({ path: ring.slice(0, 8).concat([ring[7]]) }))).toMatch(/^path\[7\] and path\[8\] are the same point/);
  });

  it("a side that is no direction", () => {
    const rule = 'from must be "+x", "-x", "+y", "-y", "+z", "-z" or a non-zero [x, y, z], not ';
    for (const [from, shown] of [[[0, 0, 0], "[0,0,0]"], ["y", '"y"'], ["toString", '"toString"'], [[0, 1], "[0,1]"], [[0, NaN, 1], "[0,NaN,1]"], [null, "null"]])
      expect(complaint(fold({ from }))).toBe(rule + shown);
  });

  it("a name that is not text, and a named stroke by its name", () => {
    expect(complaint(fold({ name: "" }))).toBe('name must be a non-empty string, not ""');
    expect(complaint(fold({ name: 3 }))).toBe("name must be a non-empty string, not 3");
    expect(complaint(fold({ name: "knuckle", width: 0 }))).toBe('("knuckle") width must be a number of mm above 0, not 0');
  });

  it("shortens a long value", () => {
    expect(complaint(fold({ width: Array(500).fill(1) })).length).toBeLessThan(140);
  });
});

describe("the options around the strokes", () => {
  it("refuses options and a detail of the wrong shape", () => {
    expect(() => readStrokes([fold()], built)).toThrow("subdiv: options must be { detail, on }, not a list — write { detail: […] }");
    expect(() => readStrokes(3, built)).toThrow("subdiv: options must be { detail, on }, not 3");
    expect(() => readStrokes({ detail: [], level: 3 }, built)).toThrow('subdiv: unknown option "level" — subdiv takes detail and on');
    expect(() => read(fold())).toThrow("subdiv: detail must be a list of strokes, not {");
  });

  it("refuses an `on` that cannot carry the strokes", () => {
    const message = "subdiv: `on` must be a cage from k.cage(...), not ";
    expect(() => read([fold()], 5)).toThrow(`${message}5`);
    expect(() => read([fold()], box().snapshot())).toThrow(`${message}{`);
    expect(() => readStrokes({ on: box() }, built)).toThrow("subdiv: `on` is given with no detail — `on` is the cage the strokes in detail are placed on");
    expect(() => read([fold()], box([20, 20, 20], [3, 2, 2])))
      .toThrow("subdiv: the cage in `on` must have the same faces as the cage being built (it has 32, the cage being built has 24)");
    expect(() => read([], box([20, 20, 20], [3, 2, 2]))).toThrow("the same faces");
    const creased = box();
    creased.crease("+z:0,0");
    expect(() => read([fold()], creased)).toThrow("subdiv: the cage in `on` must have the same creases as the cage being built");
  });
});

describe("the keys", () => {
  const key = (detail, on) => strokeShapeKey(read(detail, on));
  it("gives the amounts in the strokes' order", () => {
    const amounts = strokeAmounts(read([fold({ depth: 1.5 }), soft({ height: -2 }), panel()]));
    expect(amounts).toBeInstanceOf(Float64Array);
    expect([...amounts]).toEqual([1.5, -2, 0.4]);
  });

  it("has one shape key for strokes that differ only in their amounts", () => {
    expect(key([fold({ depth: 0 }), soft({ height: -1 }), panel({ height: 2 })])).toBe(key([fold(), soft(), panel()]));
    expect(key([fold({ from: [0, 3, 0] })])).toBe(key([fold({ from: "+y" })]));
    expect(key([fold()], box())).toBe(key([fold()], box()));
  });

  it("has another for anything else", () => {
    const moved = box();
    moved.move("+z:0,0", 1);
    const keys = [
      key([fold()]), key([soft()]), key([fold(), fold()]), key([fold({ path: [[0, 0, 0.1], ...LINE.slice(1)] })]),
      key([fold({ width: 2.1 })]), key([fold({ from: "+y" })]), key([fold({ from: "-y" })]), key([fold({ rim: 0.4 })]),
      key([fold({ fade: 0.3 })]), key([fold({ wobble: 0.5 })]), key([fold({ name: "a" })]),
      key([panel()]), key([panel({ edge: 0.5 })]), key([fold()], box()), key([fold()], moved),
    ];
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("tells one stroke from two when its name spells out the text between them", () => {
    const two = read([fold({ name: "a" }), fold({ name: "b", path: [[0, 5, 0], [9, 5, 0]] })]);
    // solid-hash.js writes strings unquoted: this name is all it writes from "a" to "b".
    const text = (x) => (Array.isArray(x) ? `[${x.map(text)}]` : x && typeof x === "object" ? `{${Object.keys(x).sort().map((k) => `${k}:${text(x[k])}`)}}` : String(x));
    for (const [keyOf, strokes] of [
      [(l) => strokedSolidKey(built, "preview", l), two.strokes],
      [strokeShapeKey, two.strokes.map((s) => ({ ...s, amount: null }))],
    ]) {
      const all = text(strokes), name = all.slice(all.indexOf("name:a") + 5, all.lastIndexOf(",path:"));
      const one = read([fold({ name, path: [[0, 5, 0], [9, 5, 0]] })]);
      expect(text(keyOf === strokeShapeKey ? [{ ...one.strokes[0], amount: null }] : one.strokes)).toBe(all);
      expect(keyOf(one)).not.toBe(keyOf(two));
    }
  });

  it("names a body by its faces and its strokes' shape, never by its points or their amounts", () => {
    const strokes = read([fold()]), body = strokedKey("faces", strokes);
    expect(strokedKey("faces", read([fold({ depth: 3 })]))).toBe(body);
    const keys = [body, strokedKey("other faces", strokes), strokedKey("faces", read([fold({ width: 3 })])), strokedKey("faces", read([fold()], box())), "faces", strokeShapeKey(strokes)];
    expect(new Set(keys).size).toBe(keys.length);
  });
});
