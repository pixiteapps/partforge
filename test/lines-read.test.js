// lines/read.js: the `lines` block and one declared line read out of derive's output.
import { describe, it, expect } from "vitest";
import { normalizeLines, linesInView, readLine, worseLimit, limitNumbers, hasLimit } from "../src/framework/lines/read.js";
import { lineMeshes, lineReadings } from "../src/framework/lines/meshes.js";
import { cable, cablePart, twist } from "./fixtures/cable-lines-fixture.js";

const source = (lines) => ({ lineInfo: () => ({ kind: "partforge.lines", lines }) });

describe("normalizeLines", () => {
  it("defaults line to the key and views to null", () => {
    expect(normalizeLines({ lines: { rope: { on: "drive" } } })).toEqual([{ name: "rope", on: "drive", line: "rope", views: null, display: null, clearance: 0, allow: [], hidden: false }]);
  });
  it("keeps declaration order and explicit line/views", () => {
    const r = normalizeLines({ lines: { a: { on: "x", line: "b", views: ["assembly"] }, c: { on: "y" } } });
    expect(r.map((e) => e.name)).toEqual(["a", "c"]);
    expect(r[0]).toEqual({ name: "a", on: "x", line: "b", views: ["assembly"], display: null, clearance: 0, allow: [], hidden: false });
  });
  it("reads clearance and allow, and falls back on bad values", () => {
    const r = normalizeLines({ lines: { a: { on: "x", clearance: 0.5, allow: ["drum"] }, b: { on: "x", clearance: -1, allow: "drum" }, c: { on: "x", clearance: NaN, allow: ["a", 3] } } });
    expect(r[0]).toMatchObject({ clearance: 0.5, allow: ["drum"] });
    expect(r[1]).toMatchObject({ clearance: 0, allow: [] });
    expect(r[2]).toMatchObject({ clearance: 0, allow: ["a"] });
  });
  it("drops malformed entries and tolerates no block", () => {
    expect(normalizeLines({ lines: { a: 3, b: null, c: {}, d: { on: "x" } } }).map((e) => e.name)).toEqual(["d"]);
    expect(normalizeLines({})).toEqual([]);
    expect(normalizeLines(null)).toEqual([]);
  });
});

describe("linesInView", () => {
  it("honours views", () => {
    const part = { lines: { a: { on: "x" }, b: { on: "x", views: ["print"] }, c: { on: "x", views: ["assembly"] } } };
    expect(linesInView(part, "assembly").map((e) => e.name)).toEqual(["a", "c"]);
    expect(linesInView(part, "print").map((e) => e.name)).toEqual(["a", "b"]);
  });
});

describe("readLine", () => {
  const a = { mode: "taut", d: 1, closed: false, length: 10, bendRatio: 4, minBendRatio: 3, points: [[0, 0, 0], [10, 0, 0]] };
  const b = { mode: "taut", d: 2, closed: true, length: 20, points: [[0, 0, 0]] };
  it("reads the named line", () => {
    const d = { drive: source({ a, b }) };
    const r = readLine(d, { name: "rope", on: "drive", line: "b", views: null });
    expect(r).toEqual({ name: "rope", on: "drive", mode: "taut", d: 2, closed: true, length: 20, bendRatio: null, minBendRatio: null, limits: [], minBend: null, minBendLimit: null, points: [[0, 0, 0]] });
    expect(readLine(d, { name: "rope", on: "drive", line: "a", views: null }).bendRatio).toBe(4);
  });
  it("throws a named error", () => {
    const decl = { name: "rope", on: "drive", line: "rope", views: null };
    expect(() => readLine({}, decl)).toThrow(/line "rope": derive\(\)\.drive is not a line source/);
    expect(() => readLine({ drive: source({ a }) }, { ...decl, line: "x" })).toThrow(/has no line "x" \(it has: "a"\)$/);
    expect(() => readLine({ drive: source({ rope: { mode: "taut", d: 1, points: [] } }) }, decl)).toThrow(/line "rope": .* has no length/);
  });
  it("reads only the source's own lines, never a prototype key", () => {
    const decl = { name: "rope", on: "drive", line: "toString", views: null };
    expect(() => readLine({ drive: source({ a }) }, decl)).toThrow(/line "rope": derive\(\)\.drive has no line "toString"/);
  });
  it("prefixes a source's own throw with the line and names the field", () => {
    const decl = { name: "rope", on: "drive", line: "rope", views: null };
    let caught;
    try { readLine({ drive: { lineInfo() { throw new Error("boom"); } } }, decl); } catch (e) { caught = e; }
    expect(caught.message).toBe('line "rope": boom');
    expect(caught.field).toBe("lines.rope");
    expect(caught.name).toBe("SpecError");
  });
});

describe("limits", () => {
  const decl = { name: "bus", on: "wiring", line: "bus", views: null };
  const read = (l) => readLine({ wiring: source({ bus: l }) }, decl);
  it("reads a slack line's limits and its smallest bend radius", () => {
    const r = read(cable({ minBend: 9.8, limits: [twist(400)] }));
    expect(r).toMatchObject({ mode: "slack", minBend: 9.8, minBendLimit: 12 });
    expect(r.limits).toEqual([
      { what: "bend", value: 9.8, limit: 12, unit: "mm", ok: false },
      { what: "twist", value: 400, limit: 360, unit: "°/m", ok: false },
    ]);
  });
  it("a malformed limit makes the line unreadable, naming the entry and its field", () => {
    const good = twist(10);
    const bad = [
      [{ ...good, value: Infinity }, "limits[1].value is Infinity, not a finite number"],
      [{ ...good, value: NaN }, "limits[1].value is NaN, not a finite number"],
      [{ ...good, limit: "360" }, 'limits[1].limit is "360", not a finite number'],
      [{ what: "bend", unit: "mm", ok: true }, "limits[1].value is undefined, not a finite number"],
      [{ ...good, what: "sag" }, 'limits[1].what is "sag", not one of "bend", "twist", "kink", "flip", "range"'],
      [{ ...good, ok: "yes" }, 'limits[1].ok is "yes", not true or false'],
      [{ ...good, unit: undefined }, "limits[1].unit is undefined, not a unit's name"],
      [null, "limits[1] is null, not an object"],
    ];
    for (const [entry, why] of bad) {
      let e;
      try { read({ ...cable(), limits: [good, entry] }); } catch (x) { e = x; }
      expect(e?.name, why).toBe("SpecError");
      expect(e.field).toBe("lines.bus");
      expect(e.message).toBe(`line "bus": derive().wiring line "bus": ${why}`);
    }
    expect(() => read({ ...cable(), limits: "bend" })).toThrow('limits is "bend", not an array');
    expect(read({ ...cable({ minBend: null }), limits: undefined }).limits).toEqual([]);
  });
  it("a slack line that gives its bend and the least allowed, but no bend limit, is judged on the two", () => {
    const bare = (o) => read({ ...cable(o), limits: [twist(10)] }).limits;
    expect(bare({ minBend: 9.8 })).toEqual([twist(10), { what: "bend", value: 9.8, limit: 12, unit: "mm", ok: false }]);
    expect(bare({ minBend: 12 })[1].ok).toBe(true);
    expect(bare({ minBendLimit: null })).toEqual([twist(10)]);
    // its own bend limit is the one that counts, and a rope is left as it was
    const own = { what: "bend", value: 9.8, limit: 8, unit: "mm", ok: true };
    expect(read({ ...cable({ minBend: 9.8 }), limits: [own] }).limits).toEqual([own]);
    expect(read({ ...cable({ minBend: 9.8 }), mode: "taut", limits: undefined }).limits).toEqual([]);
  });
  it("hasLimit: a line has something to be judged on, though it may be straight just now", () => {
    expect(hasLimit(read(cable()))).toBe(true);
    expect(hasLimit(read(cable({ minBend: null })))).toBe(true);
    expect(hasLimit(read(cable({ minBend: null, minBendLimit: null })))).toBe(false); // an access line
    const rope = (o) => read({ mode: "taut", d: 1, length: 10, bendRatio: 10, ...o });
    expect(hasLimit(rope())).toBe(false);
    expect(hasLimit(rope({ minBendRatio: 18 }))).toBe(true);
  });
  it("reads a straight slack line: no bend, no bend limit", () => {
    expect(read(cable({ minBend: null }))).toMatchObject({ minBend: null, minBendLimit: 12, limits: [], bendRatio: null });
  });
  it("worseLimit: failing beats passing, then the one further past; a bend is worse smaller", () => {
    const bend = (value) => ({ what: "bend", value, limit: 12, unit: "mm", ok: value >= 12 });
    expect(worseLimit(bend(11), bend(13))).toBe(true);
    expect(worseLimit(bend(13), bend(14))).toBe(true);
    expect(worseLimit(bend(9), bend(11))).toBe(true);
    expect(worseLimit(bend(11), bend(11))).toBe(false);
    expect(worseLimit(twist(400), twist(380))).toBe(true);
    // an ok:false reading wins whatever its margin
    expect(worseLimit({ ...twist(100), ok: false }, twist(300))).toBe(true);
  });
});

describe("limitNumbers", () => {
  it("adds decimals only while the two would print the same", () => {
    expect(limitNumbers({ value: 9.8, limit: 12, unit: "mm" })).toEqual(["9.8 mm", "12 mm"]);
    expect(limitNumbers({ value: 11.998, limit: 12, unit: "mm" })).toEqual(["11.998 mm", "12 mm"]);
    expect(limitNumbers({ value: 360.00004, limit: 360, unit: "°/m" })).toEqual(["360.00004°/m", "360°/m"]);
    expect(limitNumbers({ value: 12 - 1e-14, limit: 12, unit: "mm" })[0]).not.toBe("12 mm");
    expect(limitNumbers({ value: 5, limit: 5, unit: "°" })).toEqual(["5°", "5°"]);
  });
});

describe("hidden", () => {
  it("only `true` hides a line", () => {
    const r = normalizeLines({ lines: { a: { on: "x", hidden: true }, b: { on: "x", hidden: "yes" } } });
    expect(r.map((e) => e.hidden)).toEqual([true, false]);
  });
  it("is left out of what is drawn, and nothing else", () => {
    const part = cablePart(() => ({ bus: cable(), access: cable() }));
    part.lines.access.hidden = true;
    const d = part.derive({ hinge: 0 });
    expect(linesInView(part, "assembly").map((e) => e.name)).toEqual(["bus", "access"]);
    expect(lineMeshes(part, "assembly", d).map((l) => l.line)).toEqual(["bus"]);
    expect([...lineReadings(part, "assembly", d).keys()]).toEqual(["bus"]);
  });
});
