import { expect, test } from "vitest";
import { lintPart } from "../src/lint.js";
import { concentricCapstan, slackCapstan, staticSlackCapstan } from "./fixtures/capstan-fixtures.js";
import { lineContactsPart } from "./fixtures/line-contacts-fixture.js";
import { cable, cablePart } from "./fixtures/cable-lines-fixture.js";

const lineFindings = (part) => {
  const r = lintPart(part);
  return [...r.errors, ...r.warnings, ...r.notes].filter((f) => f.rule.startsWith("line-"));
};
const GATE = { _view: { lineContacts: 0 } };
const swept = (part) => ({ ...part, verify: { sweeps: { drive: { param: "motorAngle" } }, expect: GATE } });

test("a moving line with no sweep warns line-unswept naming the param", () => {
  for (const part of [concentricCapstan, slackCapstan]) {
    const f = lineFindings(part);
    expect(f.map((x) => x.rule)).toEqual(["line-unswept"]);
    expect(f[0].severity).toBe("warning");
    expect(f[0].path).toBe("verify.sweeps");
    expect(f[0].message).toContain("motorAngle");
    expect(f[0].message).toContain("rope");
    expect(f[0].message).toContain("assembly");
    expect(f[0].hint).toContain('verify.sweeps: { motorAngle: { param: "motorAngle" } }');
    expect(f[0].hint).toContain('verify.expect._view: { lineDrift: "<=0.2" }');
  }
});

test("a sweep of the param covers the line", () => {
  expect(lineFindings(swept(concentricCapstan))).toEqual([]);
  expect(lineFindings(swept(slackCapstan))).toEqual([]);
  // a sweep that moves no piece still covers it: verify reads the line along it (lineSweeps)
  expect(lineFindings(swept(staticSlackCapstan))).toEqual([]);
});

test("a sweep that runs only in another view does not cover it", () => {
  const part = {
    ...concentricCapstan,
    views: { assembly: { label: "Assembly" }, other: { label: "Other" } },
    verify: { sweeps: { drive: { param: "motorAngle", views: ["other"] } }, expect: GATE },
  };
  const f = lineFindings(part);
  expect(f.map((x) => x.rule)).toEqual(["line-unswept"]);
  expect(f[0].message).toContain('view "assembly"');
});

test("a line shown only in a view the param is swept in is clean", () => {
  const part = {
    ...concentricCapstan,
    views: { assembly: { label: "Assembly" }, other: { label: "Other" } },
    lines: { rope: { on: "drive", views: ["other"] } },
    verify: { sweeps: { drive: { param: "motorAngle", views: ["other"] } }, expect: GATE },
  };
  expect(lineFindings(part)).toEqual([]);
});

test("a line that does not move with the param is clean", () => {
  const still = { ...concentricCapstan, derive: () => ({ drive: concentricCapstan.derive({ motorAngle: 0 }).drive }) };
  expect(lineFindings(still)).toEqual([]);
});

test("an unknown source is a line-bad-source error", () => {
  const f = lineFindings(swept({ ...concentricCapstan, lines: { rope: { on: "nope" } } }));
  expect(f.map((x) => x.rule)).toEqual(["line-bad-source"]);
  expect(f[0].severity).toBe("error");
  expect(f[0].path).toBe("lines.rope");
  expect(f[0].message).toContain("nope");
});

test("an unknown line name is a line-bad-source error", () => {
  const f = lineFindings(swept({ ...concentricCapstan, lines: { rope: { on: "drive", line: "x" } } }));
  expect(f.map((x) => x.rule)).toEqual(["line-bad-source"]);
  expect(f[0].path).toBe("lines.rope");
  expect(f[0].message).toContain('"x"');
});

test("a missing or non-string on is a line-bad-source error", () => {
  for (const entry of [{}, { on: 3 }, { on: "" }, "drive"]) {
    const f = lineFindings(swept({ ...concentricCapstan, lines: { rope: entry } }));
    expect(f.map((x) => x.rule), JSON.stringify(entry)).toEqual(["line-bad-source"]);
    expect(f[0].path).toBe("lines.rope");
  }
});

test("an unknown view is a line-bad-source error", () => {
  const f = lineFindings(swept({ ...concentricCapstan, lines: { rope: { on: "drive", views: ["ghost"] } } }));
  expect(f.map((x) => x.rule)).toEqual(["line-bad-source"]);
  expect(f[0].message).toContain("ghost");
});

test("an empty views list is a line-bad-source error: the line shows in no view", () => {
  const f = lineFindings(swept({ ...concentricCapstan, lines: { rope: { on: "drive", views: [] } } }));
  expect(f.map((x) => x.rule)).toEqual(["line-bad-source"]);
  expect(f[0].severity).toBe("error");
  expect(f[0].path).toBe("lines.rope");
  expect(f[0].message).toBe("lines.rope.views is empty, so the line is shown in no view");
});

test("display must be an object with a 0xRRGGBB colour", () => {
  const rules = (display) => lineFindings(swept({ ...concentricCapstan, lines: { rope: { on: "drive", display } } })).map((x) => x.rule);
  expect(rules("red")).toEqual(["line-bad-source"]);
  expect(rules({ color: "red" })).toEqual(["line-bad-source"]);
  expect(rules({ color: "#ff0000" })).toEqual(["line-bad-source"]);
  expect(rules({ color: 1.5 })).toEqual(["line-bad-source"]);
  expect(rules({ color: -1 })).toEqual(["line-bad-source"]);
  expect(rules({ color: 0x1000000 })).toEqual(["line-bad-source"]);
  expect(rules({ color: 3 })).toEqual([]);
  expect(rules({ color: 0xff0000 })).toEqual([]);
});

test("a line whose mesh name is a sub-part's is a line-bad-source error", () => {
  const part = swept({ ...concentricCapstan, parts: { ...concentricCapstan.parts, "line:rope": { ...concentricCapstan.parts.drum } } });
  const f = lineFindings(part);
  expect(f.map((x) => x.rule)).toEqual(["line-bad-source"]);
  expect(f[0].severity).toBe("error");
  expect(f[0].path).toBe("lines.rope");
  expect(f[0].message).toBe('lines.rope is drawn as a mesh named "line:rope", the name of a sub-part');
});

test("clearance must be a finite number of at least 0", () => {
  const rules = (clearance) => lineFindings(lineContactsPart({ clearance })).map((x) => x.rule);
  for (const bad of [-1, "2", NaN, Infinity, null, {}, []]) {
    const part = lineContactsPart();
    part.lines.rope.clearance = bad;
    expect(lineFindings(part).filter((x) => x.rule === "line-bad-source"), String(bad)).toHaveLength(1);
  }
  expect(rules(0)).not.toContain("line-bad-source");
  expect(rules(0.5)).not.toContain("line-bad-source");
});

test("allow must be an array of sub-part names", () => {
  const f = (allow) => lineFindings(lineContactsPart({ allow })).filter((x) => x.rule === "line-bad-source");
  for (const bad of ["drum", { drum: 1 }, [1], ["drum", 2], 5]) {
    const found = f(bad);
    expect(found.length, JSON.stringify(bad)).toBe(1);
    expect(found[0].severity).toBe("error");
    expect(found[0].path).toBe("lines.rope");
  }
  const ghost = f(["drum", "ghost"]);
  expect(ghost).toHaveLength(1);
  expect(ghost[0].message).toContain('"ghost"');
  expect(ghost[0].message).toContain("not a sub-part");
  expect(f(["drum", "pulley"])).toEqual([]);
});

test("hidden must be a boolean", () => {
  const f = (hidden) => {
    const part = lineContactsPart();
    return lineFindings({ ...part, lines: { rope: { ...part.lines.rope, hidden } } }).filter((x) => x.rule === "line-bad-source");
  };
  for (const bad of ["yes", 1, null, {}]) {
    const found = f(bad);
    expect(found.length, JSON.stringify(bad)).toBe(1);
    expect(found[0]).toMatchObject({ severity: "error", path: "lines.rope" });
    expect(found[0].message).toContain("hidden");
  }
  expect(f(true)).toEqual([]);
  expect(f(false)).toEqual([]);
  expect(lineFindings({ ...lineContactsPart(), lines: 3 })[0].hint).toContain("hidden");
});

test("a malformed limit is a line-bad-source error", () => {
  const part = cablePart(() => ({ bus: cable({ limits: [{ what: "twist", value: Infinity, limit: 360, unit: "°/m", ok: false }] }) }));
  const f = lineFindings(part).filter((x) => x.rule === "line-bad-source");
  expect(f).toHaveLength(1);
  expect(f[0]).toMatchObject({ severity: "error", path: "lines.bus" });
  expect(f[0].message).toContain("limits[1].value is Infinity");
});

test("line-unchecked-contacts: other pieces, a sweep, and no lineContacts expectation", () => {
  const f = lineFindings(lineContactsPart());
  expect(f.map((x) => x.rule)).toEqual(["line-unchecked-contacts"]);
  expect(f[0].severity).toBe("warning");
  expect(f[0].path).toBe("verify.expect._view");
  expect(f[0].message).toContain("rope");
  expect(f[0].hint).toContain('verify.expect._view: { lineContacts: 0 }');
  expect(f[0].hint).toContain("allow");
});

test("the lineContacts expectation clears the warning", () => {
  expect(lineFindings(lineContactsPart({ verify: { expect: { _view: { lineContacts: 0 } } } }))).toEqual([]);
});

test("a function-form expect that gates lineContacts clears the warning too", () => {
  expect(lineFindings(lineContactsPart({ verify: { expect: () => ({ _view: { lineContacts: 0 } }) } }))).toEqual([]);
});

test("lineContacts: null or undefined does not count as a gate", () => {
  for (const v of [null, undefined]) {
    for (const expect_ of [{ _view: { lineContacts: v } }, () => ({ _view: { lineContacts: v } })]) {
      expect(lineFindings(lineContactsPart({ verify: { expect: expect_ } })).map((x) => x.rule)).toEqual(["line-unchecked-contacts"]);
    }
  }
});

test("no warning when the part declares no sweep", () => {
  const part = lineContactsPart();
  const { sweeps: _s, ...verify } = part.verify;
  expect(lineFindings({ ...part, verify }).map((x) => x.rule)).toEqual(["line-unswept"]);
});

test("a non-exportable third piece still warns: the oracle checks every in-view piece", () => {
  const part = lineContactsPart();
  const parts = { ...part.parts, post: { ...part.parts.post, exportable: false } };
  const f = lineFindings({ ...part, parts });
  expect(f.map((x) => x.rule)).toEqual(["line-unchecked-contacts"]);
  expect(f[0].message).toContain('"post"');
});

test("no warning when every in-view piece is allowed", () => {
  expect(lineFindings(lineContactsPart({ allow: ["drum", "pulley", "post"] }))).toEqual([]);
});

test("no warning when the line shows only in a view that holds nothing else", () => {
  const part = lineContactsPart({ allow: ["drum", "pulley"] });
  const parts = { ...part.parts, post: { ...part.parts.post, views: { other: part.parts.post.views.assembly } } };
  const views = { assembly: { label: "Assembly" }, other: { label: "Other" } };
  expect(lineFindings({ ...part, parts, views, lines: { rope: { ...part.lines.rope, views: ["assembly"] } } })).toEqual([]);
});

test("a part with no lines block yields nothing", () => {
  const { lines: _l, ...noLines } = concentricCapstan;
  expect(lineFindings(noLines)).toEqual([]);
});

test("a slack line's line-unswept hint adds the lineLimits gate; a rope's does not", () => {
  const moving = cablePart((hinge) => {
    const c = cable();
    return { bus: { ...c, points: c.points.map(([x, y, z]) => [x, y, z + hinge]) } };
  });
  const f = lineFindings({ ...moving, verify: { expect: GATE } });
  expect(f.map((x) => x.rule)).toEqual(["line-unswept"]);
  expect(f[0].hint).toContain('verify.expect._view: { lineDrift: "<=0.2", lineLimits: 0 }');
  expect(lineFindings(concentricCapstan)[0].hint).not.toContain("lineLimits");
});

test("a moving access line's line-unswept hint asks for the sweep and lineContacts, not length or limits", () => {
  // a harness's `access:<port>` line: straight, with no limit of its own
  const moving = cablePart((hinge) => ({
    "access:board": { mode: "slack", d: 4, closed: false, length: 20, bendRatio: null, minBendRatio: null, minBend: null, minBendLimit: null, limits: [], points: [[0, 0, hinge], [20, 0, hinge]] },
  }));
  const [entry] = Object.values(moving.lines);
  const f = lineFindings({ ...moving, lines: { boardAccess: { ...entry, line: "access:board", hidden: true } }, verify: { expect: GATE } });
  expect(f.map((x) => x.rule)).toEqual(["line-unswept"]);
  expect(f[0].hint).toMatch(/^Add verify\.sweeps: \{ \w+: \{ param: "\w+" \} \} and verify\.expect\._view: \{ lineContacts: 0 \}/);
  expect(f[0].hint).not.toMatch(/lineDrift|lineLimits/);
});

test("the shape hint names every helper that makes a line source", () => {
  const [f] = lineFindings({ ...concentricCapstan, lines: { rope: {} } });
  for (const word of ["`capstan` from `partforge/mechanisms`", "`line()` from `partforge/lines`", "`harness()` from `partforge/wiring`"]) expect(f.hint).toContain(word);
});
