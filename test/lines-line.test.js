// line(): the taut-rope solver as a line source, published as partforge/lines.
import { describe, it, expect } from "vitest";
import { line, LINE_ROPE_MATERIALS } from "../src/lines.js";
import { solveTaut } from "../src/framework/lines/taut.js";
import { ROPE_MATERIALS } from "../src/framework/lines/materials.js";
import { readLine } from "../src/framework/lines/read.js";

// Task 1's perpendicular-drum fixture: two drums on axes at right angles, between two anchors.
const through = () => [
  { kind: "anchor", at: [-40, -10, 0] },
  { kind: "drum", name: "p", center: [0, 0, 0], axis: [0, 0, 1], radius: 8, side: "ccw" },
  { kind: "drum", name: "q", center: [30, 20, 15], axis: [1, 0, 0], radius: 6, side: "cw" },
  { kind: "anchor", at: [30, 60, 40] },
];

describe("line()", () => {
  it("reads through readLine with the solver's length", () => {
    const src = line({ rope: { d: 1 }, through: through() });
    const solved = solveTaut({ d: 1, through: through() });
    const r = readLine({ rope: src }, { name: "rope", on: "rope", line: "line", views: null });
    expect(r.length).toBe(solved.length);
    expect(r.mode).toBe("taut");
    expect(r.d).toBe(1);
    expect(r.closed).toBe(false);
    expect(r.bendRatio).toBe(12);
    expect(r.points.length).toBe(solved.points.length);
  });

  it("names the line and leaves bendRatio null with no drum", () => {
    const src = line({ rope: { d: 1 }, through: [{ kind: "anchor", at: [0, 0, 0] }, { kind: "anchor", at: [10, 0, 0] }], name: "string" });
    const info = src.lineInfo();
    expect(Object.keys(info.lines)).toEqual(["string"]);
    expect(info.lines.string.bendRatio).toBeNull();
    expect(info.lines.string.minBendRatio).toBeNull();
  });

  it("reports spans, wraps and the bend verdict", () => {
    const rep = line({ rope: { d: 1, minBendRatio: 20 }, through: through() }).report();
    expect(rep.bend.min).toBe(12);
    expect(rep.bend.required).toBe(20);
    expect(rep.bend.ok).toBe(false);
    expect(rep.spans).toHaveLength(3);
    for (const k of ["from", "to", "length", "fleet", "fleetFrom", "fleetTo"]) expect(rep.spans[0]).toHaveProperty(k);
    expect(rep.wraps.map((w) => w.on)).toEqual(["p", "q"]);
    for (const k of ["on", "angle", "turns", "bendRatio", "runOff"]) expect(rep.wraps[0]).toHaveProperty(k);
    expect(rep.length).toBeGreaterThan(0);
    expect(line({ rope: { d: 1, minBendRatio: 10 }, through: through() }).report().bend.ok).toBe(true);
    expect(line({ rope: { d: 1 }, through: through() }).report().bend).toEqual({ min: 12 });
  });

  it("throws a line: SpecError for an unknown material and bad input", () => {
    expect(() => line({ rope: { d: 1, material: "nylon" }, through: through() })).toThrow(/^line: rope\.material/);
    expect(() => line()).toThrow(/^line: /);
    expect(() => line({ rope: { d: 1 }, through: [] })).toThrow(/line/);
  });

  it("refuses a dotted element name and a name used twice; unnamed elements are fine", () => {
    const dotted = through(); dotted[1].name = "p.x";
    expect(() => line({ rope: { d: 1 }, through: dotted })).toThrow(/^line: through\[1\]\.name: "p\.x" may not contain "\."/);
    const twice = through(); twice[2].name = "p";
    expect(() => line({ rope: { d: 1 }, through: twice })).toThrow(/^line: through\[2\]\.name: "p" names two elements/);
    const anchorTwice = through(); anchorTwice[0].name = "q";
    expect(() => line({ rope: { d: 1 }, through: anchorTwice })).toThrow(/^line: through\[2\]\.name/);
    try { line({ rope: { d: 1 }, through: twice }); } catch (e) { expect(e.field).toBe("through[2].name"); }
    const unnamed = through(); delete unnamed[1].name; delete unnamed[2].name;
    expect(() => line({ rope: { d: 1 }, through: unnamed })).not.toThrow();
  });

  it("hands out fresh arrays from lineInfo() on every call", () => {
    const src = line({ rope: { d: 1 }, through: through() });
    const a = src.lineInfo().lines.line;
    const before = a.points[0][0];
    a.points[0][0] = 999;
    a.points.push([1, 2, 3]);
    const b = src.lineInfo().lines.line;
    expect(b.points[0][0]).toBe(before);
    expect(b.points).not.toBe(a.points);
    expect(b.points.length).toBe(a.points.length - 1);
  });

  it("handleInfo() describes the elements as solved, whatever the caller does to through later", () => {
    const t = through();
    t[0].name = "start";
    const src = line({ rope: { d: 1 }, through: t });
    const before = src.handleInfo();
    t[1].center[1] = 50;
    t[2].center = [0, 0, 0];
    t[0].at = [5, 5, 5];
    t[1].name = "moved";
    t.push({ kind: "anchor", name: "late", at: [0, 0, 0] });
    expect(src.handleInfo()).toEqual(before);
    // and fresh copies each call
    src.handleInfo().points["p.center"][0] = 77;
    expect(src.handleInfo().points["p.center"]).toEqual([0, 0, 0]);
  });

  it("refuses a non-string element name", () => {
    for (const name of [5, null, {}, true]) {
      const t = through(); t[1].name = name;
      let err;
      try { line({ rope: { d: 1 }, through: t }); } catch (e) { err = e; }
      expect(err?.name).toBe("SpecError");
      expect(err.field).toBe("through[1].name");
      expect(err.message).toMatch(/^line: through\[1\]\.name: must be a string/);
    }
  });

  it("refuses a missing or non-object element with a SpecError on through[i]", () => {
    const sparse = through(); delete sparse[1];
    const cases = [sparse, [...through().slice(0, 2), 7, ...through().slice(3)], [null, ...through().slice(1)], [[1, 2, 3], ...through().slice(1)]];
    const idx = [1, 2, 0, 0];
    cases.forEach((t, c) => {
      let err;
      try { line({ rope: { d: 1 }, through: t }); } catch (e) { err = e; }
      expect(err?.name).toBe("SpecError");
      expect(err.field).toBe(`through[${idx[c]}]`);
      expect(err.message).toMatch(new RegExp(`^line: through\\[${idx[c]}\\]: `));
    });
  });

  it("refuses a closed that is not a boolean", () => {
    for (const closed of ["false", 1, 0, null]) {
      let err;
      try { line({ rope: { d: 1 }, closed, through: through() }); } catch (e) { err = e; }
      expect(err?.name).toBe("SpecError");
      expect(err.field).toBe("closed");
    }
    expect(() => line({ rope: { d: 1 }, closed: false, through: through() })).not.toThrow();
  });

  it("accepts a preset and lists the preset names", () => {
    expect(() => line({ rope: { d: 1, material: "uhmwpe" }, through: through() })).not.toThrow();
    expect(LINE_ROPE_MATERIALS).toEqual(Object.keys(ROPE_MATERIALS));
  });

  it("is a point source for handles, named elements only", () => {
    const t = through();
    t[0].name = "start";
    const h = line({ rope: { d: 1 }, through: t }).handleInfo();
    expect(h.kind).toBe("partforge.points");
    expect(h.points).toEqual({ start: [-40, -10, 0], "p.center": [0, 0, 0], "q.center": [30, 20, 15] });
    expect(h.axes).toEqual({ p: { origin: [0, 0, 0], direction: [0, 0, 1] }, q: { origin: [30, 20, 15], direction: [1, 0, 0] } });
    expect(h.lines).toEqual([]);
  });
});

describe("the authoring guide's line() example", () => {
  // docs/AUTHORING-PARTS.md, "Lines": a rope over a spool and an idler on an axis at right
  // angles to it. Keep the two in step.
  const guideThrough = [
    { kind: "anchor", at: [-40, -10, 0] },
    { kind: "drum", name: "spool", center: [0, 0, 0], axis: [0, 0, 1], radius: 8, side: "ccw" },
    { kind: "drum", name: "idler", center: [30, 20, 15], axis: [1, 0, 0], radius: 6, side: "cw" },
    { kind: "anchor", at: [30, 60, 40] },
  ];

  it("solves, leans each span off its drum's plane and reads through a lines block", () => {
    const rope = line({ rope: { d: 1.2, material: "uhmwpe" }, through: guideThrough, name: "rope" });
    const rep = rope.report();
    expect(rep.length).toBeGreaterThan(0);
    expect(rep.spans[1].fleetFrom).not.toBe(rep.spans[1].fleetTo);
    expect(rep.wraps.map((w) => w.on)).toEqual(["spool", "idler"]);
    const r = readLine({ rope }, { name: "rope", on: "rope", line: "rope", views: null });
    expect(r.mode).toBe("taut");
    expect(r.length).toBe(rope.lineInfo().lines.rope.length);
  });
});

describe("partforge/lines entry", () => {
  it("imports nothing outside src/framework/lines/ and geometry/errors.js", async () => {
    const { walk } = await import("./helpers/import-graph.js");
    const { files } = walk(new URL("../src/lines.js", import.meta.url).pathname, "lines walk");
    const root = new URL("../src/", import.meta.url).pathname;
    const outside = [...files].map((f) => f.replace(root, "")).filter((f) => f !== "lines.js" && !f.startsWith("framework/lines/") && f !== "framework/geometry/errors.js");
    expect(outside).toEqual([]);
  });
});
