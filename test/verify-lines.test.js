// The line gates: `lineDrift` (how much a declared line's length changes along the
// declared sweeps) and `lineBend` (its smallest bend ratio, at the measured pose and along
// the sweeps), both `_view` gates in verify.
import { beforeAll, describe, expect, it } from "vitest";
import { bootManifoldKernel } from "../src/testing.js";
import { verify, VIEW_METRICS } from "../src/framework/oracle/verify.js";
import { measure } from "../src/framework/oracle/measure.js";
import { runSweeps, SWEEP_UNREADABLE } from "../src/framework/oracle/sweep.js";
import { concentricCapstan, slackCapstan, staticSlackCapstan, make } from "./fixtures/capstan-fixtures.js";
import { collideBar } from "./fixtures/collide-bar.js";
import { lineContactsPart } from "./fixtures/line-contacts-fixture.js";
import { cable, cablePart, twist } from "./fixtures/cable-lines-fixture.js";
import { lintPart } from "../src/lint.js";

let k;
beforeAll(async () => { k = await bootManifoldKernel(); });

const swept = (part) => ({ ...part, verify: { sweeps: { drive: { param: "motorAngle" } } } });
const gated = (part, view) => ({ ...part, verify: { sweeps: { drive: { param: "motorAngle" } }, expect: { _view: view } } });
// A quick lap reuses a seed measured without sweeps, as jobs.js's quick inspect does.
const run = (part, quick = false) => verify(k, part, quick
  ? { view: "assembly", quick, seed: { params: {}, result: measure(k, part, "assembly", {}, { sweeps: false }) } }
  : { view: "assembly" });
const gateOf = (v, metric) => v.cases[0].checks.find((c) => c.metric === metric);

describe("lineDrift", () => {
  it("passes a concentric drive", () => {
    const v = run(gated(concentricCapstan, { lineDrift: "<=0.2" }));
    expect(gateOf(v, "lineDrift")).toMatchObject({ status: "pass", kind: "gate" });
    expect(gateOf(v, "lineDrift").actual).toBeLessThan(0.2);
    expect(v.ok).toBe(true);
  });
  it("fails a slack drive, naming its pattern and hint", () => {
    const v = run(gated(slackCapstan, { lineDrift: "<=0.2" }));
    const c = gateOf(v, "lineDrift");
    expect(c).toMatchObject({ status: "fail", pattern: "line-drift", hint: VIEW_METRICS.lineDrift.hint });
    expect(c.actual).toBeGreaterThan(19);
    expect(v.ok).toBe(false);
  });
  it("is withheld when the line cannot be read along a motion", () => {
    const flaky = {
      ...concentricCapstan,
      derive: (p) => {
        const c = make(p.motorAngle);
        return { drive: { ...c, lineInfo() { if (p.motorAngle > 50) throw new Error("snapped"); return c.lineInfo(); } } };
      },
    };
    const v = run(gated(flaky, { lineDrift: "<=0.2" }));
    const c = gateOf(v, "lineDrift");
    expect(c).toMatchObject({ status: "skip", unevaluated: true });
    expect(c.message).toMatch(/^not evaluated — line "rope" could not be read along sweep "drive" \(at [\d.]+\): snapped$/);
    expect(v.ok).toBe(null);
  });
  it("names the row's view in the withheld message when it has one", () => {
    const facts = { lines: [{ name: "rope" }], sweeps: [{ name: "drive", view: "print", lines: [{ name: "rope", error: "snapped", at: 51 }] }] };
    expect(VIEW_METRICS.lineDrift.withheld(facts)).toBe('not evaluated — line "rope" could not be read along sweep "drive" in view "print" (at 51): snapped');
  });
  it("is withheld on a quick lap", () => {
    const v = run(gated(concentricCapstan, { lineDrift: "<=0.2" }), true);
    const c = gateOf(v, "lineDrift");
    expect(c).toMatchObject({ status: "skip", unevaluated: true, message: "not measured (quick check)" });
    expect(v.ok).toBe(null);
  });
  it("skips with its skip message on a part with no lines", () => {
    const { lines: _l, ...noLines } = concentricCapstan;
    const v = run(gated(noLines, { lineDrift: "<=0.2" }));
    const c = gateOf(v, "lineDrift");
    expect(c).toMatchObject({ status: "skip", message: VIEW_METRICS.lineDrift.skipMessage });
    expect(c.unevaluated).toBeUndefined();
  });
  it("skips, not withheld, on a quick lap of a part with no lines", () => {
    const { lines: _l, ...noLines } = concentricCapstan;
    const v = run(gated(noLines, { lineDrift: "<=0.2" }), true);
    const c = gateOf(v, "lineDrift");
    expect(c).toMatchObject({ status: "skip", message: VIEW_METRICS.lineDrift.skipMessage });
    expect(c.unevaluated).toBeUndefined();
  });
  it("reads 0 only when no declared sweep runs in the view at all", () => {
    expect(VIEW_METRICS.lineDrift.extract({ lines: [{ name: "rope" }], sweeps: [] })).toBe(0);
    // a sweep that moves no piece still reads the line (measure's lineSweeps)
    const still = { lines: [{ name: "rope" }], sweeps: [], lineSweeps: [{ name: "drive", lines: [{ name: "rope", drift: 3 }] }] };
    expect(VIEW_METRICS.lineDrift.extract(still)).toBe(3);
  });
  it("fails a slack drive whose sweep moves no piece", () => {
    const v = run(gated(staticSlackCapstan, { lineDrift: "<=0.2" }));
    const c = gateOf(v, "lineDrift");
    expect(c).toMatchObject({ status: "fail", pattern: "line-drift" });
    expect(c.actual).toBeGreaterThan(19);
    expect(v.ok).toBe(false);
    // and sweepContacts reads exactly what it read before: no row, so 0
    expect(VIEW_METRICS.sweepContacts.extract({ sweeps: [], lineSweeps: [{ name: "drive", lines: [] }] })).toBe(0);
  });
  it("reads a seed's lineSweeps, admitted or grafted onto a re-measure", () => {
    const admitted = gated(staticSlackCapstan, { lineDrift: "<=0.2" });
    const seedOf = (part) => ({ params: {}, result: measure(k, part, "assembly", {}, { minWall: false }) });
    const s1 = seedOf(admitted);
    expect(s1.result.lineSweeps).toHaveLength(1);
    expect(gateOf(verify(k, admitted, { view: "assembly", seed: s1 }), "lineDrift").status).toBe("fail");
    // a min-wall gate the seed did not read: the case is re-measured, the seed's sweeps grafted on
    const grafted = { ...admitted, verify: { ...admitted.verify, expect: { ...admitted.verify.expect, drum: { minWall: ">=1" } } } };
    const v = verify(k, grafted, { view: "assembly", seed: seedOf(grafted) });
    expect(gateOf(v, "lineDrift")).toMatchObject({ status: "fail" });
    expect(gateOf(v, "lineDrift").actual).toBeGreaterThan(19);
  });
  it("the locate is null", () => {
    expect(VIEW_METRICS.lineDrift.locate({})).toBe(null);
  });
});

describe("lineBend", () => {
  // The fixture's drum is radius 6 under a 1.2 mm rope: a bend ratio of 12 / 1.2 = 10.
  it("fails below the declared ratio", () => {
    const v = run(gated(concentricCapstan, { lineBend: ">=12" }));
    const c = gateOf(v, "lineBend");
    expect(c).toMatchObject({ status: "fail", pattern: "line-bend", hint: VIEW_METRICS.lineBend.hint });
    expect(c.actual).toBeCloseTo(10, 6);
    expect(v.ok).toBe(false);
  });
  it("passes at or under the drum's ratio", () => {
    const v = run(gated(concentricCapstan, { lineBend: ">=8" }));
    expect(gateOf(v, "lineBend")).toMatchObject({ status: "pass" });
    expect(v.ok).toBe(true);
  });
  it("is evaluated on a quick lap, from the measured pose", () => {
    const v = run(gated(concentricCapstan, { lineBend: ">=12" }), true);
    expect(gateOf(v, "lineBend")).toMatchObject({ status: "fail", actual: 10 });
    expect(v.ok).toBe(false);
  });
  it("takes the smaller of the rows' readings and the measured pose", () => {
    const facts = { lines: [{ name: "rope", bendRatio: 14 }], sweeps: [{ name: "a", lines: [{ name: "rope", bendMin: 9 }] }, { name: "b", lines: [{ name: "rope", bendMin: 11 }] }] };
    expect(VIEW_METRICS.lineBend.extract(facts)).toBe(9);
    expect(VIEW_METRICS.lineBend.withheld(facts)).toBe(null);
    // one erroring reading among several withholds it, though the others read
    const unread = { ...facts, sweeps: [...facts.sweeps, { name: "c", lines: [{ name: "rope", error: "x", at: 1 }] }] };
    expect(VIEW_METRICS.lineBend.extract(unread)).toBe(null);
    expect(VIEW_METRICS.lineBend.withheld(unread)).toBe('not evaluated — line "rope" could not be read along sweep "c" (at 1): x');
  });
  it("is withheld when a line cannot be read at the measured pose, whatever the others read", () => {
    const part = {
      ...concentricCapstan,
      derive: (p) => ({ drive: make(p.motorAngle), aux: { lineInfo() { throw new Error("boom"); } } }),
      lines: { rope: { on: "drive" }, cable: { on: "aux", line: "rope" } },
    };
    const v = run(gated(part, { lineBend: ">=8" }), true);
    const c = gateOf(v, "lineBend");
    expect(c).toMatchObject({ status: "skip", unevaluated: true, message: 'not evaluated — line "cable" could not be read at the measured pose: boom' });
    expect(v.ok).toBe(null);
  });
  it("skips when no line has a bend", () => {
    expect(VIEW_METRICS.lineBend.extract({ lines: [{ name: "rope", bendRatio: null }] })).toBe(null);
    const v = run({ ...collideBar, verify: { expect: { _view: { lineBend: ">=12" } } } });
    expect(gateOf(v, "lineBend")).toMatchObject({ status: "skip" });
  });
});

// Two lines on one drive, the second's source snapping past motorAngle 50.
describe("one unreadable line among several", () => {
  const twoLines = {
    ...concentricCapstan,
    derive: (p) => {
      const c = make(p.motorAngle);
      return { drive: c, aux: { lineInfo() { if (p.motorAngle > 50) throw new Error("snapped"); return c.lineInfo(); } } };
    },
    lines: { rope: { on: "drive" }, cable: { on: "aux", line: "rope" } },
  };
  it("keeps the row's contacts, clear and the other line's reading", () => {
    const [row] = runSweeps(k, swept(twoLines), "assembly");
    const [plain] = runSweeps(k, swept(concentricCapstan), "assembly");
    expect(row.contacts).toEqual(plain.contacts);
    expect(row.clear).toBe(plain.clear);
    expect(row.lines.map((l) => l.name)).toEqual(["rope", "cable"]);
    expect(row.lines[0]).toEqual(plain.lines[0]);
    expect(row.lines[1]).toMatchObject({ name: "cable", error: 'line "cable": snapped' });
  });
  it("withholds lineDrift and lineBend", () => {
    const v = run(gated(twoLines, { lineDrift: "<=0.2", lineBend: ">=8" }));
    for (const metric of ["lineDrift", "lineBend"]) {
      const c = gateOf(v, metric);
      expect(c, metric).toMatchObject({ status: "skip", unevaluated: true });
      expect(c.message, metric).toMatch(/^not evaluated — line "cable" could not be read along sweep "drive" \(at [\d.]+\): snapped$/);
    }
    expect(v.ok).toBe(null);
  });
});

describe("lineContacts", () => {
  const gate = (part) => gateOf(run({ ...part, verify: { ...part.verify, expect: { _view: { lineContacts: "0" } } } }), "lineContacts");
  it("passes when the post stands clear", () => {
    expect(gate(lineContactsPart({ postIn: 0 }))).toMatchObject({ status: "pass", actual: 0 });
  });
  it("fails naming the line and the piece, with pattern, hint and location", () => {
    const c = gate(lineContactsPart({ postIn: 1 }));
    expect(c).toMatchObject({ status: "fail", actual: 1, pattern: "line-contacts", hint: VIEW_METRICS.lineContacts.hint });
    expect(c.note).toContain('"rope"');
    expect(c.note).toContain('"post"');
    expect(c.location).toHaveLength(3);
  });
  it("fails naming the drum when it is not allowed", () => {
    const c = gate(lineContactsPart({ postIn: 0, allow: [] }));
    expect(c.status).toBe("fail");
    expect(c.note).toContain('"drum"');
  });
  it("is withheld when the line's source cannot be read", () => {
    const part = lineContactsPart({ postIn: 0 });
    const v = run({ ...part, lines: { rope: { ...part.lines.rope, on: "nope" } }, verify: { ...part.verify, expect: { _view: { lineContacts: "0" } } } });
    expect(gateOf(v, "lineContacts")).toMatchObject({ status: "skip", unevaluated: true });
    expect(v.ok).toBe(null);
  });
  it("is withheld, with lineBend and lineDrift, when a declared sweep cannot be read", () => {
    // the sweep names no param of the part: it is never stepped, so the rope is never read along it
    const part = lineContactsPart({ postIn: 0, verify: { sweeps: { drive: { param: "nope" } } } });
    const row = runSweeps(k, part, "assembly")[0];
    expect(row.skipped).toBe("unreadable");
    expect(row.lines).toEqual([{ name: "rope", error: SWEEP_UNREADABLE, at: null }]);
    const v = run({ ...part, verify: { ...part.verify, expect: { _view: { lineContacts: "0", lineBend: ">=1", lineDrift: "<=100" } } } });
    for (const metric of ["lineContacts", "lineBend", "lineDrift"]) {
      expect(gateOf(v, metric), metric).toMatchObject({ status: "skip", unevaluated: true });
    }
    expect(v.ok).toBe(null);
  });
  it("is a plain skip with no lines", () => {
    const { lines: _l, ...noLines } = lineContactsPart();
    expect(gate(noLines)).toMatchObject({ status: "skip", message: VIEW_METRICS.lineContacts.skipMessage });
  });
  it("withholds on an unread clearance unless a contact is known", () => {
    const m = VIEW_METRICS.lineContacts;
    const unread = { lines: [{ name: "rope", clearanceError: "timeout" }] };
    expect(m.extract(unread)).toBe(null);
    expect(m.withheld(unread)).toBe("not evaluated — a line's clearance could not be read: timeout");
    const known = { lines: [{ name: "rope", clearance: { b: "post", distance: 0, at: [1, 2, 3] }, contact: true }, { name: "x", clearanceError: "timeout" }] };
    expect(m.extract(known)).toBe(1);
    expect(m.withheld(known)).toBe(null);
    const row = { lines: [{ name: "rope" }], sweeps: [{ name: "d", lines: [{ name: "rope", contacts: [{ b: "post", at: [0, 0, 0], value: 3 }, { b: "post", at: [0, 0, 1], value: 4 }, { b: "drum", at: [0, 0, 2], value: 5 }], clearanceError: "timeout" }] }] };
    expect(m.extract(row)).toBe(2);
  });
  // (the seed here is measured with pair distances: jobs.js's real quick lap, gaps: false,
  // reads no clearance and withholds the gate — test/measure-line-clearance.test.js)
  it("is evaluated from the pose alone on a seed measured without sweeps", () => {
    const part = lineContactsPart({ postIn: 1 });
    const c = gateOf(run({ ...part, verify: { ...part.verify, expect: { _view: { lineContacts: "0" } } } }, true), "lineContacts");
    expect(c).toMatchObject({ status: "fail", actual: 1 });
  });
});

describe("lineLimits", () => {
  const m = VIEW_METRICS.lineLimits;
  const view = { lineLimits: 0 };
  const dip = (h) => 9.8 + Math.abs(h - 90) / 10;
  it("fails with the line, the limit and the motion value", () => {
    const v = run(cablePart((h) => ({ bus: cable({ minBend: dip(h) }) }), { view }));
    const c = gateOf(v, "lineLimits");
    expect(c).toMatchObject({ status: "fail", kind: "gate", actual: 1, pattern: "line-limits", hint: m.hint, note: 'line "bus": bend 9.8 mm, limit 12 mm (at 90)' });
    expect(v.ok).toBe(false);
  });
  it("passes when every limit is ok, and for a straight line with no bend to judge", () => {
    for (const at of [() => ({ bus: cable({ limits: [twist(100)] }) }), () => ({ bus: cable({ minBend: null }) })]) {
      const v = run(cablePart(at, { view }));
      const c = gateOf(v, "lineLimits");
      expect(c).toMatchObject({ status: "pass", actual: 0 });
      expect(c.note).toBeUndefined();
      expect(v.ok).toBe(true);
    }
  });
  it("counts each (line, limit) pair once, at the pose and along the sweeps", () => {
    const bad = () => cable({ minBend: 9, limits: [twist(400)] });
    const c = gateOf(run(cablePart(() => ({ bus: bad(), power: bad() }), { view })), "lineLimits");
    expect(c).toMatchObject({ status: "fail", actual: 4 });
  });
  it("the note takes a pair's worst reading, and leaves `at` off at the pose", () => {
    const l = (value) => ({ what: "kink", value, limit: 5, unit: "°", ok: value <= 5 });
    const facts = { lines: [{ name: "bus", limits: [l(8)] }], sweeps: [{ name: "a", lines: [{ name: "bus", limits: [{ ...l(20), at: 41.5 }] }] }] };
    expect(m.note(facts)).toBe('line "bus": kink 20°, limit 5° (at 41.5)');
    expect(m.note({ lines: facts.lines })).toBe('line "bus": kink 8°, limit 5°');
    expect(m.extract(facts)).toBe(1);
  });
  it("is withheld when a line cannot be read, as lineBend is", () => {
    const part = cablePart(() => ({ bus: cable() }), { view: { ...view, lineBend: ">=1" } });
    part.derive = (p) => ({ wiring: { lineInfo: () => { if (p.hinge > 100) throw new Error("snapped"); return { kind: "partforge.lines", lines: { bus: cable() } }; } } });
    const v = run(part);
    const c = gateOf(v, "lineLimits");
    expect(c).toMatchObject({ status: "skip", unevaluated: true });
    expect(c.message).toMatch(/^not evaluated — line "bus" could not be read along sweep "hinge" \(at [\d.]+\): snapped$/);
    expect(c.message).toBe(gateOf(v, "lineBend").message);
    expect(v.ok).toBe(null);
  });
  it("is withheld, never 0, when a limit's number is not finite", () => {
    for (const value of [Infinity, NaN]) {
      // at the pose, and only along the sweep
      for (const from of [0, 90]) {
        const bad = { what: "twist", value, limit: 360, unit: "°/m", ok: false };
        const v = run(cablePart((h) => ({ bus: cable({ limits: h >= from ? [bad] : [] }) }), { view: { ...view, lineBend: ">=1", lineDrift: "<=1" } }));
        for (const metric of ["lineLimits", "lineBend", "lineDrift"]) {
          const c = gateOf(v, metric);
          expect(c, metric).toMatchObject({ status: "skip", unevaluated: true });
          expect(c.message, metric).toContain(`limits[1].value is ${value}, not a finite number`);
        }
        expect(v.ok).toBe(null);
      }
    }
  });
  it("still fails on a limit passed before the line stopped reading along the sweep", () => {
    const part = cablePart(() => ({ bus: cable() }), { view });
    part.derive = (p) => ({ wiring: { lineInfo: () => {
      if (p.hinge > 100) throw new Error("snapped");
      return { kind: "partforge.lines", lines: { bus: cable({ limits: [twist(p.hinge * 5)] }) } };
    } } });
    const v = run(part);
    expect(gateOf(v, "lineLimits")).toMatchObject({ status: "fail", actual: 1 });
    expect(gateOf(v, "lineLimits").note).toMatch(/^line "bus": twist \d+(\.\d+)?°\/m, limit 360°\/m \(at [\d.]+\)$/);
    expect(v.ok).toBe(false);
  });
  it("the note's two numbers never print the same", () => {
    expect(m.note({ lines: [{ name: "bus", limits: [{ what: "bend", value: 11.998, limit: 12, unit: "mm", ok: false }] }] })).toBe('line "bus": bend 11.998 mm, limit 12 mm');
  });
  it("a limit known to be passed fails it, whatever else is unread (as lineContacts)", () => {
    const known = { lines: [{ name: "bus", limits: [twist(400)] }, { name: "x", error: "boom" }] };
    expect(m.extract(known)).toBe(1);
    expect(m.withheld(known)).toBe(null);
    const unknown = { lines: [{ name: "bus", limits: [twist(4)] }, { name: "x", error: "boom" }] };
    expect(m.extract(unknown)).toBe(null);
    expect(m.withheld(unknown)).toBe('not evaluated — line "x" could not be read at the measured pose: boom');
  });
  it("covers a rope's declared minimum ratio, at the pose and along a sweep", () => {
    expect(m.note({ lines: [{ name: "rope", bendRatio: 15, minBendRatio: 18 }] })).toBe('line "rope": bend ratio 15, limit 18');
    expect(m.extract({ lines: [{ name: "rope", bendRatio: 18, minBendRatio: 18 }] })).toBe(0);
    const swept = { lines: [{ name: "rope", bendRatio: 20, minBendRatio: 18 }], sweeps: [{ name: "a", lines: [{ name: "rope", bendMin: 15, bendMinAt: 30, minBendRatio: 18 }] }] };
    expect(m.extract(swept)).toBe(1);
    expect(m.note(swept)).toBe('line "rope": bend ratio 15, limit 18 (at 30)');
    const strict = { ...concentricCapstan, derive: (p) => ({ drive: { ...make(p.motorAngle), lineInfo: () => {
      const info = make(p.motorAngle).lineInfo();
      return { ...info, lines: { rope: { ...info.lines.rope, minBendRatio: 18 } } };
    } } }) };
    expect(gateOf(run(gated(strict, view)), "lineLimits")).toMatchObject({ status: "fail", actual: 1, note: 'line "rope": bend ratio 10, limit 18' });
  });
  it("has no verdict when no line in the view has a limit", () => {
    const access = { name: "boardAccess", mode: "slack", minBend: null, minBendLimit: null };
    const free = { name: "rope", mode: "taut", bendRatio: 15, minBendRatio: null };
    for (const lines of [[access], [free], [access, free]]) {
      expect(m.extract({ lines })).toBe(null);
      expect(m.withheld({ lines })).toBe("not evaluated — no line in this view has a limit to be held to");
    }
    // nor along a sweep; and one line that has a limit is enough, straight or not
    const row = (l) => ({ lines: [free], sweeps: [{ name: "a", lines: [{ name: "bus", mode: "slack", ...l }] }] });
    expect(m.extract(row({}))).toBe(null);
    expect(m.extract(row({ minBendLimit: 12 }))).toBe(0);
    expect(m.extract(row({ limits: [{ ...twist(100), at: 3 }] }))).toBe(0);
    expect(m.extract({ lines: [access, { ...access, name: "bus", minBendLimit: 12 }] })).toBe(0);
    expect(m.extract({ lines: [{ ...free, bendRatio: null, minBendRatio: 18 }] })).toBe(0);
    const v = run(gated(concentricCapstan, view));
    expect(gateOf(v, "lineLimits")).toMatchObject({ status: "skip", unevaluated: true });
    expect(gateOf(v, "lineLimits").hint).toMatch(/minBendRatio/);
    expect(v.ok).toBe(null);
  });
  it("a hidden access line beside a cable neither passes nor blocks it", () => {
    const access = { ...cable({ minBend: null, minBendLimit: null }) };
    expect(gateOf(run(cablePart(() => ({ bus: cable(), access }), { view })), "lineLimits")).toMatchObject({ status: "pass", actual: 0 });
    expect(gateOf(run(cablePart(() => ({ access }), { view })), "lineLimits")).toMatchObject({ status: "skip", unevaluated: true });
  });
  it("judges a slack line on its bend and the least allowed when it gives no bend limit", () => {
    const bare = (h) => ({ ...cable({ minBend: dip(h) }), limits: [] });
    expect(gateOf(run(cablePart((h) => ({ bus: bare(h) }), { view })), "lineLimits")).toMatchObject({ status: "fail", actual: 1, note: 'line "bus": bend 9.8 mm, limit 12 mm (at 90)' });
  });
  it("words a joint past its range by the degrees it is outside", () => {
    const range = { what: "range", value: 12.5, limit: 0, unit: "°", ok: false };
    expect(m.note({ lines: [{ name: "bus", limits: [range] }] })).toBe('line "bus": 12.5° outside a joint\'s range');
  });
  it("a line's own bend limit stands in for the ratio, never beside it", () => {
    const own = (ok) => ({ what: "bend", value: ok ? 14 : 9, limit: 12, unit: "mm", ok });
    expect(m.extract({ lines: [{ name: "bus", bendRatio: 15, minBendRatio: 18, limits: [own(false)] }] })).toBe(1);
    expect(m.extract({ lines: [{ name: "bus", bendRatio: 15, minBendRatio: 18, limits: [own(true)] }] })).toBe(0);
    expect(m.extract({ lines: [{ name: "bus", bendRatio: 15, minBendRatio: 18, limits: [twist(400)] }] })).toBe(2);
  });
  it("reads the pose alone on a quick lap, and skips with no line", () => {
    const bad = cablePart(() => ({ bus: cable({ minBend: 9 }) }), { view });
    expect(gateOf(run(bad, true), "lineLimits")).toMatchObject({ status: "fail", actual: 1, note: 'line "bus": bend 9 mm, limit 12 mm' });
    expect(gateOf(run({ ...collideBar, verify: { expect: { _view: view } } }), "lineLimits")).toMatchObject({ status: "skip", message: m.skipMessage });
  });
  it("lint knows the metric", () => {
    const r = lintPart(cablePart(() => ({ bus: cable() }), { view }));
    expect([...r.errors, ...r.warnings].filter((f) => f.rule === "verify-unknown-metric")).toEqual([]);
  });
});
