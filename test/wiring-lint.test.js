// The wiring domain's connector access: the line a mating plug needs clear in front of a port
// (`lineInfo().lines["access:<port>"]`), and the two lint rules that read `harnessInfo()`.
import { beforeAll, describe, expect, it, test } from "vitest";
import { bootManifoldKernel } from "../src/testing.js";
import { harness, serviceLoop } from "../src/framework/domains/wiring/index.js";
import { WIRING_LINT_RULES } from "../src/framework/domains/wiring/lint.js";
import { readLine } from "../src/framework/lines/read.js";
import { verify } from "../src/framework/oracle/verify.js";
import { lintPart } from "../src/lint.js";

const X = [1, 0, 0], Y = [0, 1, 0];

// A cable across a hinge on Z at the origin, 40 mm of it either side. `anchored` puts a clip
// between each connector and the loop; without it the loop hangs off the connectors themselves.
const loop = (angle) => serviceLoop({ center: [0, 0, 0], axis: [0, 0, 1], angle, range: [0, 90], bulge: [0, -1, 0] });
const hinged = ({ anchored = true, access = 20, angle = 0, on = {} } = {}) => harness({
  cables: { bus: { d: 4, minBend: 5 } },
  ports: {
    board: { at: [anchored ? -40 : -20, 0, 0], dir: X, ...(access ? { access } : {}), ...on },
    motor: { frame: "arm", at: [anchored ? 40 : 20, 0, 0], dir: [-1, 0, 0], ...(access ? { access } : {}) },
  },
  clips: anchored ? { a: { at: [-20, 0, 0], dir: X }, b: { frame: "arm", at: [20, 0, 0], dir: X } } : {},
  runs: { bus: { cable: "bus", path: anchored ? ["board", "a", loop(angle), "b", "motor"] : ["board", loop(angle), "motor"] } },
}, { arm: { at: [0, 0, 0], rotate: { axis: "z", deg: angle } } });

const READ = {
  bus: { on: "wiring" },
  boardAccess: { on: "wiring", line: "access:board", hidden: true },
  motorAccess: { on: "wiring", line: "access:motor", hidden: true },
};
const part = (derive, lines = READ, more = {}) => ({
  meta: { title: "Wired", units: "mm" },
  parameters: [],
  defaults: {},
  derive,
  parts: { base: { label: "Base", build: (k) => k.box({ min: [0, 0, -9], max: [10, 10, -8] }), views: { assembly: (s) => s } } },
  views: { assembly: { label: "Assembly" } },
  ...(lines ? { lines } : {}),
  ...more,
});
const wired = (h, lines, more) => part(() => ({ wiring: h }), lines, more);
const findings = (p, rule) => {
  const r = lintPart(p);
  return [...r.errors, ...r.warnings, ...r.notes].filter((f) => (rule ? f.rule === rule : WIRING_LINT_RULES.some((w) => w.id === f.rule)));
};

// --- the access line ----------------------------------------------------------------------

/** One straight run from `board`, the port edited by `on`; `aux` a second, thicker cable on it. */
const straight = (on = {}, { aux = false, runs, frames } = {}) => harness({
  cables: { bus: { d: 4, minBend: 5 }, fat: { d: 7, minBend: 9 } },
  ports: { board: { at: [10, 0, 0], dir: [2, 0, 0], ...on } },
  clips: { c1: { ...(on.frame ? { frame: on.frame } : {}), at: [50, 0, 0] } },
  runs: runs ?? { bus: { cable: "bus", path: ["board", "c1"] }, ...(aux ? { aux: { cable: "fat", path: ["c1", "board"] } } : {}) },
}, frames);
const access = (h, port = "board") => h.lineInfo().lines[`access:${port}`];
const thrown = (fn) => { try { fn(); } catch (e) { expect(e.code, e.message).toBe("SPEC"); return e; } throw new Error("nothing was thrown"); };

test("a port with access has a straight line out of it, 0.1 mm off its face", () => {
  const h = straight({ access: 20 });
  expect(Object.keys(h.lineInfo().lines)).toEqual(["bus", "access:board"]);
  expect(access(h)).toEqual({
    mode: "slack", d: 4, closed: false, length: 20, bendRatio: null, minBendRatio: null,
    minBend: null, minBendLimit: null, limits: [], points: [[10.1, 0, 0], [30.1, 0, 0]],
  });
  expect(readLine({ wiring: h }, { name: "boardAccess", on: "wiring", line: "access:board" })).toMatchObject({ length: 20, limits: [], minBend: null });
  expect(access(straight())).toBeUndefined();
  expect(Object.keys(h.report().runs)).toEqual(["bus"]);
  // fresh and plain each time, like the runs' own lines
  access(h).points[0][0] = 99;
  expect(access(h).points[0][0]).toBe(10.1);
  expect(JSON.parse(JSON.stringify(h.lineInfo()))).toStrictEqual(h.lineInfo());
});

test("it goes where the port's frame puts the port", () => {
  const { points } = access(straight({ access: 20, frame: "arm" }, { frames: { arm: { at: [0, 0, 5], rotate: { axis: "z", deg: 90 } } } }));
  [[0, 10.1, 5], [0, 30.1, 5]].forEach((q, i) => q.forEach((c, j) => expect(points[i][j]).toBeCloseTo(c, 9)));
});

test("its diameter is the thickest cable on the port, whichever end, or accessD", () => {
  expect(access(straight({ access: 20 }, { aux: true })).d).toBe(7);
  expect(access(straight({ access: 20, accessD: 12 }, { aux: true })).d).toBe(12);
  expect(access(straight({ access: 20, accessD: 12 }, { runs: {} })).d).toBe(12);
  expect(straight({ access: 20, accessD: 12 }).harnessInfo().ports.board).toMatchObject({ access: 20, accessD: 12 });
  expect(straight().harnessInfo().ports.board).toMatchObject({ access: null, accessD: null });
});

test("a port no cable reaches must say how thick its plug is", () => {
  const e = thrown(() => straight({ access: 20 }, { runs: {} }));
  expect(e.field).toBe("ports.board.accessD");
  expect(e.message).toMatch(/^harness: ports\.board\.accessD: /);
  expect(() => straight({}, { runs: {} })).not.toThrow();
});

test.each([0, -1, NaN, "12"])("accessD %s is refused", (accessD) => {
  expect(thrown(() => straight({ access: 20, accessD })).field).toBe("ports.board.accessD");
});

test("an access line too long for numbers is refused", () => {
  expect(thrown(() => straight({ at: [1.7e308, 0, 0], access: 1.7e308, accessD: 5 }, { runs: {} })).field).toBe("ports.board.access");
});

test("a run's name holds no colon, so none can pass for an access line", () => {
  const e = thrown(() => straight({ access: 20 }, { runs: { "access:board": { cable: "bus", path: ["board", "c1"] } } }));
  expect(e.field).toBe("runs.access:board");
  expect(e.message).toContain('":"');
});

describe("a post in front of the connector", () => {
  let k;
  beforeAll(async () => { k = await bootManifoldKernel(); });
  // the board the port sits in ends at x = 10, where the port is
  const posted = (gap, on = {}) => wired(straight({ access: 20, ...on }), { boardAccess: READ.boardAccess }, {
    parts: {
      board: { label: "Board", build: (kk) => kk.box({ min: [0, -10, -10], max: [10, 10, 10] }), views: { assembly: (s) => s } },
      post: { label: "Post", build: (kk) => kk.cylinder({ r: 2, h: 40, center: true }), views: { assembly: (s) => s.translate([10 + gap, on.postY ?? 0, 0]) } },
    },
    verify: { expect: { _view: { lineContacts: 0 } } },
  });
  const gate = (p) => verify(k, p, { view: "assembly" }).cases[0].checks.find((c) => c.metric === "lineContacts");

  it("fails lineContacts inside the access, and passes past it", () => {
    expect(gate(posted(5))).toMatchObject({ status: "fail", actual: 1, note: 'line "boardAccess" touches piece "post"' });
    expect(gate(posted(25))).toMatchObject({ status: "pass", actual: 0 });
  });
  it("reads a fat plug by its accessD", () => {
    // the post's side is 4 mm off the axis: clear of a 4 mm cable, not of a 10 mm plug
    expect(gate(posted(5, { postY: 6 }))).toMatchObject({ status: "pass", actual: 0 });
    expect(gate(posted(5, { postY: 6, accessD: 10 }))).toMatchObject({ status: "fail", actual: 1 });
  });
});

// --- flex-unanchored ----------------------------------------------------------------------

test("flex-unanchored fires once per connector a crossing hangs from, and not on the clipped twin", () => {
  const f = findings(wired(hinged({ anchored: false })), "flex-unanchored");
  expect(f).toHaveLength(2);
  for (const [i, port] of ["board", "motor"].entries()) {
    expect(f[i]).toMatchObject({ severity: "warning", pattern: "flex-unanchored" });
    for (const word of ['run "bus"', `port "${port}"`, "serviceLoop"]) expect(f[i].message).toContain(word);
  }
  expect(f[0].hint).toContain('path: ["board", "boardClip", serviceLoop(…), …]');
  expect(f[1].hint).toContain('path: [… , serviceLoop(…), "motorClip", "motor"]');
  expect(f[1].hint).toContain('frame: "arm"');
  expect(f[0].hint).not.toContain('frame: "');
  expect(findings(wired(hinged()))).toEqual([]);
});

// --- connector-no-access ------------------------------------------------------------------

test("connector-no-access: a port with no access, naming it and what the check would do", () => {
  const f = findings(wired(hinged({ access: 0 }), null), "connector-no-access");
  expect(f.map((x) => x.rule)).toEqual(["connector-no-access", "connector-no-access"]);
  expect(f[0]).toMatchObject({ severity: "warning", pattern: "connector-no-access" });
  expect(f[0].message).toContain('port "board"');
  expect(f[0].hint).toContain("access: 20");
  expect(f[0].hint).toContain('lines: { boardAccess: { on: "wiring", line: "access:board", hidden: true } }');
  expect(f[0].hint).toContain("lineContacts: 0");
  expect(f[0].hint).not.toContain("accessD");
});

test("connector-no-access: an access no lines entry reads", () => {
  const { boardAccess, motorAccess } = READ;
  const names = (lines) => findings(wired(hinged(), lines), "connector-no-access").map((x) => [x.rule, /port "(\w+)"/.exec(x.message)[1]]);
  expect(names(null)).toEqual([["connector-no-access", "board"], ["connector-no-access", "motor"]]);
  expect(names({ boardAccess })).toEqual([["connector-no-access", "motor"]]);
  // another source's line of that name is not this port's
  expect(names({ boardAccess, motorAccess: { ...motorAccess, on: "other" } })).toEqual([["connector-no-access", "motor"]]);
  // an entry with no `line` reads the line of its own name (lines/read.js)
  expect(names({ boardAccess, "access:motor": { on: "wiring" } })).toEqual([]);
  expect(names({ boardAccess, motorAccess: { on: "wiring" } })).toEqual([["connector-no-access", "motor"]]);
  // the hint uses the key the harness is under
  const f = findings(part(() => ({ cables: hinged() }), null), "connector-no-access");
  expect(f[0].hint).toContain('boardAccess: { on: "cables", line: "access:board"');
});

test("one harness under two keys is judged once, and an entry on either key reads it", () => {
  const two = (lines) => findings(part(() => { const h = hinged(); return { wiring: h, alias: h }; }, lines));
  expect(two(null).map((x) => x.rule)).toEqual(["connector-no-access", "connector-no-access", "cable-unread"]);
  expect(two({ boardAccess: { ...READ.boardAccess, on: "alias" }, motorAccess: READ.motorAccess, bus: { on: "alias" } })).toEqual([]);
});

test("two harnesses with one port name are told two different keys", () => {
  const f = findings(part(() => ({ leftArm: hinged(), rightArm: hinged() }), null), "connector-no-access");
  const keys = f.map((x) => /lines: \{ (\w+): \{ on: "(\w+)", line: "(.+?)"/.exec(x.hint).slice(1));
  expect(keys).toEqual([
    ["leftArmBoardAccess", "leftArm", "access:board"], ["leftArmMotorAccess", "leftArm", "access:motor"],
    ["rightArmBoardAccess", "rightArm", "access:board"], ["rightArmMotorAccess", "rightArm", "access:motor"],
  ]);
});

test("a port no run uses is told to give accessD too, or its hint would throw", () => {
  const h = straight({}, { runs: {} });
  expect(findings(wired(h, null))[0].hint).toContain("accessD");
});

test("a hint's key is quoted when the port's name is no identifier", () => {
  const h = harness({ cables: { bus: { d: 4, minBend: 5 } }, ports: { "j-1": { at: [0, 0, 0], dir: Y, accessD: 5, access: 9 } }, runs: {} });
  expect(findings(wired(h, null))[0].hint).toContain('lines: { "j-1Access": { on: "wiring", line: "access:j-1", hidden: true } }');
});

// --- cable-unread -------------------------------------------------------------------------

test("cable-unread: a run no lines entry reads, naming it and what is not checked", () => {
  const { bus, ...rest } = READ;
  const f = findings(wired(hinged(), rest));
  expect(f.map((x) => x.rule)).toEqual(["cable-unread"]);
  expect(f[0]).toMatchObject({ severity: "warning", path: "lines", pattern: "cable-unread" });
  expect(f[0].message).toBe('run "bus" is read by no lines entry, so its cable is not drawn and nothing checks its bend, its twist or what it touches');
  expect(f[0].hint).toContain('lines: { bus: { on: "wiring" } }');
  expect(f[0].hint).toContain("lineLimits: 0");
  expect(findings(wired(hinged(), READ))).toEqual([]);
  // an entry of another name names the run; one on another source, or of another line, is not it
  expect(findings(wired(hinged(), { ...rest, cable: { on: "wiring", line: "bus" } }))).toEqual([]);
  expect(findings(wired(hinged(), { ...rest, cable: bus }), "cable-unread")).toHaveLength(1);
  expect(findings(wired(hinged(), { ...rest, bus: { on: "other" } }), "cable-unread")).toHaveLength(1);
});

test("cable-unread: two harnesses with one run name are told two different keys", () => {
  const f = findings(part(() => ({ leftArm: hinged(), rightArm: hinged() }), null), "cable-unread");
  expect(f.map((x) => /lines: \{ (.+?) \} \}/.exec(x.hint)[1])).toEqual(['leftArmBus: { on: "leftArm", line: "bus"', 'rightArmBus: { on: "rightArm", line: "bus"']);
});

// --- nothing to judge ---------------------------------------------------------------------

test.each([
  ["no harness", () => ({ size: 4, text: "x", none: null })],
  ["a derive that throws", () => { throw new Error("derive broke"); }],
  ["a harnessInfo() that throws", () => ({ wiring: { harnessInfo() { throw new Error("no"); } } })],
  ["another kind of info", () => ({ wiring: { harnessInfo: () => ({ kind: "other", ports: { a: {} } }) } })],
  ["malformed info", () => ({ a: { harnessInfo: () => null }, b: { harnessInfo: () => ({ kind: "partforge.harness" }) }, c: { harnessInfo: () => ({ kind: "partforge.harness", ports: { p: null }, runs: { r: null, s: { path: 3 }, t: { path: [null, 4] } } }) } })],
])("no rule fires, or throws, on %s", (name, derive) => {
  const r = lintPart(part(derive, null));
  const all = [...r.errors, ...r.warnings, ...r.notes];
  // `c` above declares one port and three runs, if broken ones
  expect(all.filter((f) => WIRING_LINT_RULES.some((w) => w.id === f.rule))).toHaveLength(name === "malformed info" ? 4 : 0);
  expect(all.filter((f) => /lint rule/.test(f.message))).toEqual([]);
});
