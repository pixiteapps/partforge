import { expect, test } from "vitest";
import { lintPart } from "../src/lint.js";
import { queryingLid } from "./fixtures/querying-lid.js";

const partWith = (collisions) => ({
  meta: { title: "T" },
  defaults: {},
  parts: {
    base: { views: ["main"], build: (k) => k.box({ size: [1, 1, 1] }) },
    lid: { views: ["main"], build: (k) => k.box({ size: [1, 1, 1] }) },
  },
  views: { main: { label: "Main" } },
  collisions,
});
const findings = (collisions) => {
  const r = lintPart(partWith(collisions));
  return [...r.errors, ...r.warnings, ...r.notes].filter((f) => f.rule.startsWith("collisions-"));
};

test("a valid block is clean", () => {
  expect(findings({ clearance: 0.2, allow: ["lid×base"], pose: false })).toEqual([]);
  expect(findings(undefined)).toEqual([]);
});

test("collisions-unknown-part names the entry", () => {
  const f = findings({ allow: ["lid×ghost"] });
  expect(f.map((x) => x.rule)).toEqual(["collisions-unknown-part"]);
  expect(f[0].severity).toBe("error");
  expect(f[0].message).toContain("lid×ghost");
});

test("collisions-bad-pair: no × or the same part twice", () => {
  for (const entry of ["lid", "lid×lid"]) {
    const f = findings({ allow: [entry] });
    expect(f.map((x) => x.rule)).toEqual(["collisions-bad-pair"]);
    expect(f[0].severity).toBe("error");
  }
});

test("collisions-bad-clearance: negative or non-numeric", () => {
  for (const clearance of [-1, "x"]) {
    const f = findings({ clearance });
    expect(f.map((x) => x.rule)).toEqual(["collisions-bad-clearance"]);
    expect(f[0].severity).toBe("error");
  }
});

test("collisions-bad-pose: pose is a boolean", () => {
  for (const pose of [0, "off", null, {}]) {
    const f = findings({ pose });
    expect(f.map((x) => x.rule)).toEqual(["collisions-bad-pose"]);
    expect(f[0].severity).toBe("error");
  }
  for (const pose of [true, false, undefined]) expect(findings({ pose })).toEqual([]);
});

test("collisions-unknown-part: an inherited key is no sub-part", () => {
  const f = findings({ allow: ["toString×lid"] });
  expect(f.map((x) => x.rule)).toContain("collisions-unknown-part");
});

// ── sweeps ──────────────────────────────────────────────────────────────────
const control = (key, min, max) => ({ key, label: key, min, max, step: 1, description: key });
const sweepPart = (sweeps, extra = {}) => ({
  meta: { title: "S" },
  parameters: [{ id: "g", title: "G", description: "d", controls: [
    control("swing", 0, 90), control("size", 1, 10), { key: "loose", label: "loose", description: "no range" },
    { type: "preset", label: "Shape", presets: { open: { swing: 0 }, shut: { swing: 90 } } },
  ] }],
  defaults: { swing: 0, size: 5, loose: 1 },
  parts: {
    base: { views: { main: (s) => s }, build: (k, p) => k.box({ size: [p.size, 1, 1] }) },
    lid: { views: { main: (s, p) => s.rotate(p.swing, [0, 0, 0], [0, 1, 0]) }, build: (k) => k.box({ size: [1, 1, 1] }) },
  },
  views: { main: { label: "Main", animations: { close: { steps: [{ duration: 1, tracks: { swing: [[0, 0], [1, 90]] } }] } } } },
  handles: {
    hinge: { point: () => [0, 0, 0], drag: "rotary", axis: [0, 1, 0], params: ["swing"] },
    reach: { point: () => [0, 0, 0], drag: "goal", params: ["swing"] },
  },
  collisions: {},
  verify: { sweeps },
  ...extra,
});
const sweepFindings = (sweeps, extra) => {
  const r = lintPart(sweepPart(sweeps, extra));
  return [...r.errors, ...r.warnings, ...r.notes].filter((f) => f.rule.startsWith("sweep-"));
};

test("valid sweeps are clean", () => {
  expect(sweepFindings({
    p: { param: "swing" }, h: { handle: "hinge" }, path: { from: "open", to: "shut" },
    wp: { path: [{ swing: 0 }, { swing: 45 }] }, a: { animation: "close" }, r: { param: "swing", range: [0, 45] },
  })).toEqual([]);
  expect(sweepFindings(undefined)).toEqual([]);
});

test("sweep-unknown-target: an unknown param, handle, preset or animation, or a param with no range", () => {
  for (const spec of [{ param: "ghost" }, { param: "loose" }, { handle: "ghost" }, { from: "open", to: "ghost" }, { animation: "ghost" }, {}]) {
    const f = sweepFindings({ s: spec });
    expect(f.map((x) => x.rule), JSON.stringify(spec)).toEqual(["sweep-unknown-target"]);
    expect(f[0].severity).toBe("error");
    expect(f[0].path).toBe("verify.sweeps.s");
  }
});

test("sweep-goal-handle warns: a goal handle is a target, not a motion", () => {
  const f = sweepFindings({ s: { handle: "reach" } });
  expect(f.map((x) => x.rule)).toEqual(["sweep-goal-handle"]);
  expect(f[0].severity).toBe("warning");
});

test("sweep-bad-clearance warns on a clearance that is no finite number", () => {
  for (const clearance of ["0.2", NaN, null, Infinity, { mm: 1 }]) {
    const f = sweepFindings({ s: { param: "swing", clearance } });
    expect(f.map((x) => x.rule), String(clearance)).toEqual(["sweep-bad-clearance"]);
    expect(f[0].severity).toBe("warning");
    expect(f[0].path).toBe("verify.sweeps.s.clearance");
  }
  expect(sweepFindings({ s: { param: "swing", clearance: NaN } })[0].message).toContain("clearance is NaN");
  for (const clearance of [0, -0.3, 0.2]) expect(sweepFindings({ s: { param: "swing", clearance } })).toEqual([]);
});

test("sweep-goal-handle's hint leads with a path between presets or an animation", () => {
  const [f] = sweepFindings({ s: { handle: "reach" } });
  expect(f.hint.startsWith("Sweep a path between presets")).toBe(true);
});

test("sweep-rebuilds warns when the motion changes a build", () => {
  const f = sweepFindings({ s: { param: "size" } });
  expect(f.map((x) => x.rule)).toEqual(["sweep-rebuilds"]);
  expect(f[0].severity).toBe("warning");
  expect(f[0].message).toContain("this sweep rebuilds geometry at every step and runs slower");
});

test("sweep-rebuilds samples the whole motion, as the engine does, not only its ends", () => {
  // The base's build reads swing only inside (40, 50): its two ends build alike.
  const parts = {
    base: { views: { main: (s) => s }, build: (k, p) => k.box({ size: [p.swing > 40 && p.swing < 50 ? 2 : 1, 1, 1] }) },
    lid: { views: { main: (s, p) => s.rotate(p.swing, [0, 0, 0], [0, 1, 0]) }, build: (k) => k.box({ size: [1, 1, 1] }) },
  };
  const f = sweepFindings({ s: { param: "swing" } }, { parts });
  expect(f.map((x) => x.rule)).toEqual(["sweep-rebuilds"]);
});

test("sweep-rebuilds stays quiet for an untrusted build that does not read the swept param", () => {
  const rules = (part) => { const r = lintPart(part); return [...r.errors, ...r.warnings, ...r.notes].map((f) => f.rule); };
  expect(rules(queryingLid())).not.toContain("sweep-rebuilds");
  expect(rules(queryingLid({ readsOpen: true }))).toContain("sweep-rebuilds");
});

test("sweep-rebuilds counts a placement that is no rigid transform", () => {
  const parts = {
    base: { views: { main: (s) => s }, build: (k) => k.box({ size: [1, 1, 1] }) },
    lid: { views: { main: (s, p) => s.scale(1 + p.swing / 90) }, build: (k) => k.box({ size: [1, 1, 1] }) },
  };
  const f = sweepFindings({ s: { param: "swing" } }, { parts });
  expect(f.map((x) => x.rule)).toEqual(["sweep-rebuilds"]);
});

// A build refused its k.data in the dry run rebuilds in every sweep because its reads are
// unknown, not because the motion changes it: the author has nothing to move out of build().
test("sweep-rebuilds stays quiet when a data piece is the only one rebuilt", () => {
  const still = (s) => s, box = (k, w = 1) => k.box({ size: [w, 1, 1] });
  const turns = (s, p) => s.rotate(p.swing, [0, 0, 0], [0, 1, 0]);
  const rules = (base, lid) => sweepFindings({ s: { param: "swing" } }, { parts: { base, lid } }).map((x) => x.rule);
  const escapes = (k) => box(k, k.data("a").w.data[0]);
  const swallows = (k) => { try { return escapes(k); } catch { return box(k); } };
  for (const build of [escapes, swallows]) {
    expect(rules({ views: { main: still }, build }, { views: { main: turns }, build: (k) => box(k) })).toEqual([]);
    expect(rules({ views: { main: still }, build: (k) => box(k) }, { views: { main: turns }, build })).toEqual([]);
    // a plain piece whose build reads the swept param is a real reason, whichever comes first
    const reads = { views: { main: still }, build: (k, p) => box(k, 1 + p.swing) };
    expect(rules(reads, { views: { main: turns }, build })).toEqual(["sweep-rebuilds"]);
    expect(rules({ views: { main: turns }, build }, reads)).toEqual(["sweep-rebuilds"]);
    // so is a data piece's own placement that is no rigid transform, at any step
    const swells = (s, p) => (p.swing > 40 ? s.scale(1 + p.swing / 90) : s);
    expect(rules({ views: { main: still }, build: (k) => box(k) }, { views: { main: swells }, build })).toEqual(["sweep-rebuilds"]);
  }
});

test("each sweep is read once per lint pass, whatever the number of sweep rules", () => {
  let reads = 0;
  const handles = { hinge: { point: () => { reads++; return [0, 0, 0]; }, drag: "rotary", axis: [0, 1, 0], params: ["swing"] } };
  const r = lintPart(sweepPart({ h: { handle: "hinge" } }, { handles }));
  const before = reads;
  expect(r.errors.filter((x) => x.rule.startsWith("sweep-"))).toEqual([]);
  // The handle rules read the point too; the sweep rules add exactly one read (readSweep's).
  const { verify: _v, ...noSweeps } = sweepPart({}, { handles });
  reads = 0;
  lintPart(noSweeps);
  expect(before - reads).toBe(1);
});

// ── motion-unswept ──────────────────────────────────────────────────────────
const hingePart = (extra = {}) => ({
  meta: { title: "H" },
  parameters: [{ id: "g", title: "G", description: "d", controls: [control("open", 0, 110)] }],
  defaults: { open: 0 },
  parts: {
    base: { views: { assembly: (s) => s }, build: (k) => k.box({ size: [10, 10, 10] }) },
    lid: { views: { assembly: (s, p) => s.rotateAbout({ axis: "X", deg: p.open, through: [0, 5, 10] }) }, build: (k) => k.box({ size: [10, 10, 10] }) },
  },
  views: { assembly: { label: "Assembly" } },
  ...extra,
});
const unswept = (part) => {
  const r = lintPart(part);
  return [...r.errors, ...r.warnings, ...r.notes].filter((f) => f.rule === "motion-unswept");
};

test("motion-unswept warns, with the hint, when a moving piece has no sweep", () => {
  const f = unswept(hingePart());
  expect(f).toHaveLength(1);
  expect(f[0].severity).toBe("warning");
  expect(f[0].message).toBe('"open" moves lid against base in view "assembly" and no sweep checks that motion');
  expect(f[0].hint).toBe('Add verify.sweeps: { open: { param: "open", clearance: 0 } } and verify.expect._view: { sweepContacts: 0 }.');
  expect(f[0].path).toBe("verify.sweeps");
});

test("motion-unswept: a sweep of the motion clears it", () => {
  expect(unswept(hingePart({ verify: { sweeps: { open: { param: "open" } } } }))).toEqual([]);
});

test("motion-unswept: a motion with no finite range asks for a min and max", () => {
  const part = hingePart();
  part.parameters[0].controls = [{ key: "open", label: "open", description: "no range" }];
  const f = unswept(part);
  expect(f).toHaveLength(1);
  expect(f[0].hint).toBe('Give the "open" control a min and max, then add verify.sweeps: { open: { param: "open", clearance: 0 } } and verify.expect._view: { sweepContacts: 0 }.');
});

// hinged-box.js declares both its sweeps; without them its two pose params are motions.
test("motion-unswept: hinged-box is clean, and warns for both pose params with its sweeps taken off", async () => {
  const part = (await import("../src/parts/hinged-box.js")).default;
  expect(unswept(part)).toEqual([]);
  const { sweeps: _sweeps, ...verify } = part.verify;
  const f = unswept({ ...part, verify });
  expect(f.find((x) => x.message.startsWith('"lidAngle" moves lid against base'))).toBeTruthy();
  expect(f.find((x) => x.message.startsWith('"lidLift" moves lid against base'))).toBeTruthy();
  for (const x of f) expect(x.severity).toBe("warning");
});

test("motion-unswept: malformed views give nothing and never throw", () => {
  for (const views of [null, [], "assembly", 3]) {
    const r = lintPart(hingePart({ views }));
    expect([...r.errors, ...r.warnings, ...r.notes].filter((f) => f.rule === "motion-unswept" || f.rule === "internal-rule-error")).toEqual([]);
  }
});
