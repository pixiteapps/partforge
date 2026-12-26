import { beforeAll, describe, expect, it } from "vitest";
import { bootManifoldKernel } from "../src/testing.js";
import { measure } from "../src/framework/oracle/measure.js";
import { measureLines, sweepLines, lineBudget, LINE_SWEEP_SAMPLES, LINE_SWEEP_BUDGET_MS, LINE_GRACE_MS } from "../src/framework/oracle/lines.js";
import { runSweeps, SWEEP_UNREADABLE } from "../src/framework/oracle/sweep.js";
import { VIEW_METRICS } from "../src/framework/verify-metrics.js";
import { collideBar } from "./fixtures/collide-bar.js";
import { concentricCapstan, slackCapstan, staticSlackCapstan, make, makeSlack } from "./fixtures/capstan-fixtures.js";
import { lineText, sweepText, lineSweepText } from "../bin/sweep-text.js";
import capstanJoint from "../src/parts/capstan-joint.js";
import { resolveParams } from "../src/framework/part-model.js";
import { cable, cablePart, twist, D } from "./fixtures/cable-lines-fixture.js";

let k;
beforeAll(async () => { k = await bootManifoldKernel(); });

describe("measure().lines", () => {
  it("reports the declared rope at the measured pose", () => {
    const r = measure(k, concentricCapstan, "assembly", { motorAngle: 40 });
    expect(r.lines).toHaveLength(1);
    const want = make(40).report().length;
    expect(r.lines[0].name).toBe("rope");
    expect(r.lines[0].on).toBe("drive");
    expect(Math.abs(r.lines[0].length - want)).toBeLessThan(1e-3);
    expect("points" in r.lines[0]).toBe(false);
  });
  it("adds no key to a part with no lines", () => {
    expect("lines" in measure(k, collideBar, "assembly")).toBe(false);
  });
  it("a source that throws is an error entry and measure still returns", () => {
    const bad = {
      ...concentricCapstan,
      derive: () => ({ drive: { lineInfo() { throw new Error("boom"); } } }),
      parts: { a: { label: "A", build: (kk) => kk.box({ min: [0, 0, 0], max: [1, 1, 1] }), views: { assembly: (s) => s } } },
    };
    const r = measure(k, bad, "assembly");
    expect(r.lines[0]).toEqual({ name: "rope", on: "drive", error: 'line "rope": boom' });
  });
  it("measureLines gives an error entry for a missing source", () => {
    expect(measureLines({ lines: { rope: { on: "nope" } } }, "assembly", {})[0].error).toMatch(/rope/);
  });
});

describe("lineText", () => {
  it("words a reading and an unreadable line", () => {
    expect(lineText({ name: "rope", on: "drive", mode: "taut", length: 212.4, bendRatio: 10, minBendRatio: 8 })).toBe("rope 212.40mm, bend 10.0 (min 8)");
    expect(lineText({ name: "rope", on: "drive", error: "boom" })).toBe("rope unreadable: boom");
  });
  it("words the nearest piece's clearance", () => {
    expect(lineText({ name: "rope", length: 286.51, bendRatio: 10, clearance: { distance: 3.2, b: "post" } })).toContain("clear 3.20mm of post");
  });
  it("words a contact at the pose as a contact, not a clearance", () => {
    const t = lineText({ name: "rope", length: 286.51, bendRatio: 10, clearance: { distance: 0, b: "post" }, contact: true });
    expect(t).toBe("rope 286.51mm, bend 10.0, touches post");
    expect(t).not.toContain("clear");
  });
  it("words a pose clearance that could not be read", () => {
    expect(lineText({ name: "rope", length: 286.51, bendRatio: 10, clearanceError: "timeout" })).toBe("rope 286.51mm, bend 10.0, clearance unread: timeout");
  });
  it("words the first contact on a sweep row", () => {
    expect(sweepText({ name: "drive", clear: true, contacts: [], lines: [{ name: "rope", drift: 0.03, contacts: [{ b: "post", value: 41.5 }] }] })).toContain(", rope touches post at 41.5");
  });
  it("words a sweep row's unread clearance", () => {
    expect(sweepText({ name: "drive", clear: true, contacts: [], lines: [{ name: "rope", drift: 0.03, contacts: [], clearanceError: "timeout" }] }))
      .toBe("drive clear, rope drift 0.03mm, rope clearance unread: timeout");
  });
  it("leaves the bend off when there is none", () => {
    expect(lineText({ name: "rope", length: 5, bendRatio: null, minBendRatio: null })).toBe("rope 5.00mm");
  });
});

const swept = (part) => ({ ...part, verify: { sweeps: { drive: { param: "motorAngle" } } } });

describe("line readings on sweep rows", () => {
  it("a concentric drive reads almost no drift along the motor sweep", () => {
    const [row] = runSweeps(k, swept(concentricCapstan), "assembly");
    expect(row.linesSampled).toBe(true);
    expect(row.lines).toHaveLength(1);
    const l = row.lines[0];
    expect(l.name).toBe("rope");
    expect(l.drift).toBeLessThan(0.2);
    expect(l.lengthMin).toBeLessThanOrEqual(l.lengthMax);
    expect(l.samples).toBeGreaterThanOrEqual(LINE_SWEEP_SAMPLES);
    expect(l.drift).toBeCloseTo(l.lengthMax - l.lengthMin, 12);
  });
  it("an eccentric pulley's drift matches a brute-force scan within 1%", () => {
    const [row] = runSweeps(k, swept(slackCapstan), "assembly");
    const l = row.lines[0];
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i <= 2000; i++) {
      const len = makeSlack(-200 + (400 * i) / 2000).lineInfo().lines.rope.length;
      lo = Math.min(lo, len); hi = Math.max(hi, len);
    }
    expect(hi - lo).toBeGreaterThan(1);
    expect(Math.abs(l.drift - (hi - lo)) / (hi - lo)).toBeLessThan(0.01);
    expect(l.samples).toBeGreaterThan(LINE_SWEEP_SAMPLES); // an interior extreme was refined
    expect(l.lengthMinAt).toBeGreaterThanOrEqual(-200);
    expect(l.lengthMaxAt).toBeLessThanOrEqual(200);
  });
  it("a row the deadline stopped still has its lines", () => {
    const [row] = runSweeps(k, swept(concentricCapstan), "assembly", {}, { deadline: 0, now: () => 1 });
    expect(row.skipped).toBe("timeout");
    expect(row.linesSampled).toBe(true);
    expect(row.lines[0].drift).toBeLessThan(0.2);
  });
  it("a source that throws past 50 ends the reading there and leaves the contacts alone", () => {
    const flaky = {
      ...swept(concentricCapstan),
      derive: (p) => {
        const c = make(p.motorAngle);
        return { drive: { ...c, lineInfo() { if (p.motorAngle > 50) throw new Error("snapped"); return c.lineInfo(); } } };
      },
    };
    const [row] = runSweeps(k, flaky, "assembly");
    const [plain] = runSweeps(k, swept(concentricCapstan), "assembly");
    expect(row.lines[0].name).toBe("rope");
    expect(row.lines[0].error).toMatch(/snapped/);
    expect(row.lines[0].at).toBeGreaterThan(50);
    expect(row.contacts).toEqual(plain.contacts);
    expect(row.clear).toBe(plain.clear);
  });
  it("a part with no lines gets no line keys on its rows", () => {
    const { lines: _l, ...noLines } = swept(concentricCapstan);
    const [row] = runSweeps(k, noLines, "assembly");
    expect("lines" in row).toBe(false);
    expect("linesSampled" in row).toBe(false);
  });
  it("an unreadable entry marks each line unread along it, so the line gates are withheld", () => {
    const part = { ...concentricCapstan, verify: { sweeps: { bad: { param: "nope" } } } };
    const rows = runSweeps(k, part, "assembly");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ skipped: "unreadable", linesSampled: true, lines: [{ name: "rope", error: SWEEP_UNREADABLE, at: null }] });
  });
  it("sweepLines reads endpoints exactly and a motion's values as …At", () => {
    const motion = { lo: 0, hi: 10, at: (v) => ({ motorAngle: v }) };
    const part = { ...concentricCapstan, derive: (p) => ({ drive: { lineInfo: () => ({ kind: "partforge.lines", lines: { rope: { length: 100 + p.motorAngle, bendRatio: 20 - p.motorAngle } } }) } }) };
    const [l] = sweepLines(part, "assembly", motion);
    expect(l).toMatchObject({ name: "rope", lengthMin: 100, lengthMinAt: 0, lengthMax: 110, lengthMaxAt: 10, drift: 10, bendMin: 10, bendMinAt: 10, samples: LINE_SWEEP_SAMPLES });
  });
});

describe("a sweep that moves no piece", () => {
  it("gives no contact row but still reads the line, as measure's lineSweeps", () => {
    const r = measure(k, swept(staticSlackCapstan), "assembly");
    expect(r.sweeps).toEqual([]);
    expect(r.lineSweeps).toHaveLength(1);
    expect(r.lineSweeps[0]).toMatchObject({ name: "drive", linesSampled: true });
    expect(r.lineSweeps[0].lines[0].name).toBe("rope");
    expect(r.lineSweeps[0].lines[0].drift).toBeGreaterThan(19);
  });
  it("runSweeps leaves it out of its rows and hands it to stillRows", () => {
    const stillRows = [];
    expect(runSweeps(k, swept(staticSlackCapstan), "assembly", {}, { stillRows })).toEqual([]);
    expect(stillRows.map((r) => r.name)).toEqual(["drive"]);
    // without a sink (verify's other views) nothing changes
    expect(runSweeps(k, swept(staticSlackCapstan), "assembly")).toEqual([]);
  });
  it("a part with no lines gets no lineSweeps key", () => {
    const { lines: _l, ...noLines } = swept(staticSlackCapstan);
    const r = measure(k, noLines, "assembly");
    expect(r.sweeps).toEqual([]);
    expect("lineSweeps" in r).toBe(false);
  });
});

describe("a row whose contact pass threw", () => {
  it("is unreadable and still has its line readings", () => {
    const broken = new Proxy({}, { get: (_t, key) => (key === "then" ? undefined : () => { throw new Error("kernel down"); }) });
    const [row] = runSweeps(broken, swept(concentricCapstan), "assembly");
    expect(row.skipped).toBe("unreadable");
    expect(row.error).toMatch(/kernel down/);
    expect(row.linesSampled).toBe(true);
    expect(row.lines[0].name).toBe("rope");
    expect(row.lines[0].drift).toBeLessThan(0.2);
  });
});

// A source carrying `n` lines whose lengths rise with the param (no interior extreme, so no
// refinement), counting derive's calls.
function counted(n) {
  const calls = { n: 0 };
  const lines = Object.fromEntries(Array.from({ length: n }, (_, i) => [`l${i}`, { on: "drive" }]));
  const part = {
    ...concentricCapstan,
    derive: (p) => {
      calls.n++;
      const ls = Object.fromEntries(Array.from({ length: n }, (_, i) => [`l${i}`, { length: 100 + i + p.motorAngle }]));
      return { drive: { lineInfo: () => ({ kind: "partforge.lines", lines: ls }) } };
    },
    lines,
  };
  return { part, calls };
}

describe("the line pass's cost", () => {
  const motion = { lo: 0, hi: 10, at: (v) => ({ motorAngle: v }) };
  it("reads every line of a source from one derive per even sample", () => {
    const { part, calls } = counted(3);
    const out = sweepLines(part, "assembly", motion);
    expect(out.map((l) => l.name)).toEqual(["l0", "l1", "l2"]);
    for (const l of out) expect(l).toMatchObject({ drift: 10, samples: LINE_SWEEP_SAMPLES });
    expect(calls.n).toBe(LINE_SWEEP_SAMPLES);
  });
  it("runs out of its own budget: an unfinished reading is error \"timeout\"", () => {
    let t = 0;
    const { part } = counted(2);
    const slow = { ...part, derive: (p) => { t += 100; return part.derive(p); } };
    const budget = lineBudget({ now: () => t, ms: LINE_SWEEP_BUDGET_MS });
    const out = sweepLines(slow, "assembly", motion, undefined, { budget });
    for (const l of out) {
      expect(l.error).toBe("timeout");
      expect(l.at).toBeGreaterThan(0);
      expect(l.at).toBeLessThan(10);
    }
    // the budget is spent: a later pass on it stops at its first reading
    const again = sweepLines(slow, "assembly", motion, undefined, { budget });
    expect(again[0]).toEqual({ name: "l0", error: "timeout", at: 0 });
  });
  it("in measure, is counted apart from the sweep deadline, and withholds lineDrift", () => {
    let t = 0;
    const slow = { ...swept(concentricCapstan), derive: (p) => { t += 100; return concentricCapstan.derive(p); } };
    const r = measure(k, slow, "assembly", {}, { now: () => t });
    const [row] = r.sweeps;
    expect(row.lines[0]).toMatchObject({ name: "rope", error: "timeout" });
    expect(VIEW_METRICS.lineDrift.extract(r)).toBe(null);
    expect(VIEW_METRICS.lineDrift.withheld(r)).toMatch(/^not evaluated — line "rope" could not be read along sweep "drive" \(at [-\d.]+\): timeout$/);
  });
  it("stops at its hard end, whatever is left of ms", () => {
    let t = 0;
    const { part } = counted(1);
    const slow = { ...part, derive: (p) => { t += 100; return part.derive(p); } };
    const budget = lineBudget({ now: () => t, ms: 1e9, end: 450 });
    const [l] = sweepLines(slow, "assembly", motion, undefined, { budget });
    expect(l.error).toBe("timeout");
    expect(t).toBeLessThanOrEqual(600);
  });
  it("in measure, ends at the sweep deadline plus LINE_GRACE_MS", () => {
    let t = 0;
    const slow = { ...swept(concentricCapstan), derive: (p) => { t += 10; return concentricCapstan.derive(p); } };
    // 33 readings at 10 ms fit the 2000 ms budget, but the deadline has passed by more than the grace
    const r = measure(k, slow, "assembly", {}, { now: () => t, deadline: -LINE_GRACE_MS - 1 });
    expect(r.sweeps[0].lines[0]).toMatchObject({ name: "rope", error: "timeout" });
    expect(VIEW_METRICS.lineDrift.extract(r)).toBe(null);
    // the same with the grace still to run: read in full
    t = 0;
    const ok = measure(k, slow, "assembly", {}, { now: () => t, deadline: 0 });
    expect(ok.sweeps[0].lines[0].drift).toBeLessThan(0.2);
  });
  it("a row's ms leaves the line pass out", () => {
    let t = 0;
    const slow = { ...swept(concentricCapstan), derive: (p) => { t += 1; return concentricCapstan.derive(p); } };
    // a deadline already passed: no contact pass runs, so the row's ms is 0 though lines were read
    const [row] = runSweeps(k, slow, "assembly", {}, { deadline: -1, now: () => t });
    expect(row.skipped).toBe("timeout");
    expect(row.ms).toBe(0);
    expect(row.lines[0].drift).toBeLessThan(0.2);
  });
});

describe("a line's limits", () => {
  const motion = { lo: 0, hi: 180, at: (v) => ({ hinge: v }) };
  const read = (part) => measureLines(part, "assembly", resolveParams(part, {}).d);

  it("a rope's report is what it was before limits existed", () => {
    // the literal was read from the code before this feature; the length to 1e-9 mm, since trig differs by platform
    const [rope] = measureLines(capstanJoint, "assembly", resolveParams(capstanJoint, {}).d);
    expect(rope).toEqual({ name: "rope", on: "drive", mode: "taut", length: expect.closeTo(286.51268206969115, 9), bendRatio: 10, minBendRatio: null });
    expect(Object.keys(rope)).toEqual(["name", "on", "mode", "length", "bendRatio", "minBendRatio"]);
  });
  it("a slack line reports its bend radius, and its limits when it has any", () => {
    expect(read(cablePart(() => ({ bus: cable({ minBend: 15 }) })))[0]).toEqual({
      name: "bus", on: "wiring", mode: "slack", length: 72.1, bendRatio: 20, minBendRatio: null, minBend: 15, minBendLimit: 12,
      limits: [{ what: "bend", value: 15, limit: 12, unit: "mm", ok: true }],
    });
    const straight = read(cablePart(() => ({ bus: cable({ minBend: null }) })))[0];
    expect(straight).toMatchObject({ minBend: null, minBendLimit: 12, bendRatio: null });
    expect("limits" in straight).toBe(false);
  });
  it("a hidden line is still measured", () => {
    expect(read(cablePart(() => ({ bus: cable() }), { extra: { hidden: true } }))[0]).toMatchObject({ name: "bus", minBend: 14.2 });
  });
  it("a sweep finds a dip under the limit in the middle, between the even samples", () => {
    // 77 lies between two even samples (73.1 and 78.75)
    const part = cablePart((h) => ({ bus: cable({ minBend: Math.min(20, 9.8 + Math.abs(h - 77)) }) }));
    const [l] = sweepLines(part, "assembly", motion);
    expect(l.limits).toHaveLength(1);
    expect(l.limits[0]).toMatchObject({ what: "bend", ok: false, limit: 12, unit: "mm" });
    expect(l.limits[0].at).toBeCloseTo(77, 1);
    expect(l.limits[0].value).toBeCloseTo(9.8, 1);
    expect(l.bendMin).toBeCloseTo((2 * l.limits[0].value) / D, 9);
    expect(l.samples).toBeGreaterThan(LINE_SWEEP_SAMPLES);
    // the refinement read past the even samples' own best
    expect(l.limits[0].value).toBeLessThan(9.8 + 78.75 - 77);
  });
  it("a rounded corner does not hide the dip of a bend with a larger limit", () => {
    // a corner always at its own 12 mm, and a loop held to 20 that dips under it around 77: the
    // reading is whichever is nearer its own limit, as harness() gives it
    const part = cablePart((h) => {
      const loop = 18 + Math.abs(h - 77);
      return { bus: loop / 20 < 1 ? cable({ minBend: loop, minBendLimit: 20 }) : cable({ minBend: 12, minBendLimit: 12 }) };
    });
    const [l] = sweepLines(part, "assembly", motion);
    expect(l.limits[0]).toMatchObject({ what: "bend", limit: 20, ok: false });
    expect(l.limits[0].at).toBeCloseTo(77, 1);
    expect(l.limits[0].value).toBeCloseTo(18, 1);
  });
  it("a cable that never bends still says what it is held to", () => {
    const [flat] = sweepLines(cablePart(() => ({ bus: cable({ minBend: null }) })), "assembly", motion);
    expect(flat.minBendLimit).toBe(12);
    const [bent, access] = sweepLines(cablePart(() => ({ bus: cable(), access: cable({ minBend: null, minBendLimit: null }) })), "assembly", motion);
    expect("minBendLimit" in bent || "minBendLimit" in access).toBe(false);
  });
  it("a line straight at some poses is read where it bends", () => {
    const part = cablePart((h) => ({ bus: cable({ minBend: h < 60 || h > 120 ? null : 10 + Math.abs(h - 91) / 10 }) }));
    const [l] = sweepLines(part, "assembly", motion);
    expect(l.limits[0].at).toBeCloseTo(91, 1);
    const [flat] = sweepLines(cablePart(() => ({ bus: cable({ minBend: null }) })), "assembly", motion);
    expect("limits" in flat).toBe(false);
    expect(flat).toMatchObject({ bendMin: null, samples: LINE_SWEEP_SAMPLES });
  });
  it("keeps the worst reading of each limit, a failing one over a passing one", () => {
    const part = cablePart((h) => ({ bus: cable({ limits: [twist(h * 3), { what: "flip", value: 1, limit: 5, unit: "mm", ok: h !== 90 }] }) }));
    const [l] = sweepLines(part, "assembly", motion);
    const by = Object.fromEntries(l.limits.map((x) => [x.what, x]));
    expect(by.bend).toMatchObject({ value: 14.2, ok: true, at: 0 });
    expect(by.twist).toEqual({ what: "twist", value: 540, limit: 360, unit: "°/m", ok: false, at: 180 });
    expect(by.flip).toMatchObject({ ok: false, at: 90 });
  });
  it("a rope's sweep reading gains only its declared minimum ratio, and only when it has one", () => {
    const m = { lo: 0, hi: 10, at: (v) => ({ motorAngle: v }) };
    const [plain] = sweepLines(concentricCapstan, "assembly", m);
    expect(Object.keys(plain)).toEqual(["name", "lengthMin", "lengthMinAt", "lengthMax", "lengthMaxAt", "drift", "bendMin", "bendMinAt", "samples"]);
    const strict = { ...concentricCapstan, derive: (p) => ({ drive: { lineInfo: () => {
      const info = make(p.motorAngle).lineInfo();
      return { ...info, lines: { rope: { ...info.lines.rope, minBendRatio: 18 } } };
    } } }) };
    expect(sweepLines(strict, "assembly", m)[0].minBendRatio).toBe(18);
  });
  it("an unread line keeps the limits read before it stopped", () => {
    const part = cablePart(() => ({ bus: cable() }));
    part.derive = (p) => ({ wiring: { lineInfo: () => {
      if (p.hinge > 100) throw new Error("snapped");
      return { kind: "partforge.lines", lines: { bus: cable({ limits: [twist(p.hinge * 5)] }) } };
    } } });
    const [l] = sweepLines(part, "assembly", motion);
    expect(l.error).toBe('line "bus": snapped');
    expect(l.limits.find((x) => x.what === "twist")).toMatchObject({ ok: false, at: 95.625 });
    // out of time in the refinement: every even reading was made
    let t = 0;
    const dip = cablePart((h) => ({ bus: cable({ minBend: 9.8 + Math.abs(h - 90) }) }));
    const slow = { ...dip, derive: (p) => { t += 1; return dip.derive(p); } };
    const [late] = sweepLines(slow, "assembly", motion, undefined, { budget: lineBudget({ now: () => t, ms: LINE_SWEEP_SAMPLES + 2 }) });
    expect(late).toMatchObject({ error: "timeout", limits: [{ what: "bend", value: 9.8, ok: false, at: 90 }] });
    // a rope's declared minimum ratio is kept the same way
    const m = { lo: 0, hi: 10, at: (v) => ({ motorAngle: v }) };
    const rope = { ...concentricCapstan, derive: (p) => ({ drive: { lineInfo: () => {
      if (p.motorAngle > 5) throw new Error("snapped");
      return { kind: "partforge.lines", lines: { rope: { mode: "taut", d: 1, length: 10, bendRatio: 10, minBendRatio: 18 } } };
    } } }) };
    expect(sweepLines(rope, "assembly", m)[0]).toMatchObject({ bendMin: 10, bendMinAt: 0, minBendRatio: 18 });
  });
  it("words a twist, kink or flip only when it fails", () => {
    const kink = { what: "kink", value: 20, limit: 5, unit: "°", ok: false };
    const bus = { name: "bus", mode: "slack", length: 72.1, minBend: 14.2, minBendLimit: 12 };
    expect(lineText({ ...bus, limits: [twist(400), kink] })).toBe("bus 72.10mm, bend R14.2 (min 12.0), twist 400°/m (max 360°/m), kink 20° (max 5°)");
    expect(lineText({ ...bus, limits: [twist(100)] })).toBe("bus 72.10mm, bend R14.2 (min 12.0)");
    const row = (l) => sweepText({ name: "hinge", clear: true, contacts: [], lines: [{ name: "bus", mode: "slack", drift: 0, ...l }] });
    const bend = { what: "bend", value: 14.2, limit: 12, unit: "mm", ok: true, at: 90 };
    expect(row({ limits: [bend, { ...twist(400), at: 41.5 }] })).toBe("hinge clear, bus bend R14.2 at 90 (min 12.0), bus twist 400°/m at 41.5 (max 360°/m)");
    expect(row({ limits: [bend, { ...twist(100), at: 41.5 }] })).toBe("hinge clear, bus bend R14.2 at 90 (min 12.0)");
    const range = { what: "range", value: 62.5, limit: 0, unit: "°", ok: false };
    expect(lineText({ ...bus, limits: [range] })).toBe("bus 72.10mm, bend R14.2 (min 12.0), 62.5° outside a joint's range");
    expect(row({ limits: [bend, { ...range, at: 41.5 }] })).toBe("hinge clear, bus bend R14.2 at 90 (min 12.0), bus 62.5° outside a joint's range at 41.5");
    // straight along the whole motion: no bend, and a cable's drift says nothing
    expect(row({})).toBe("hinge clear");
    expect(row({ limits: [{ ...kink, at: 0 }] })).toBe("hinge clear, bus kink 20° at 0 (max 5°)");
    // an unread line still names the failures it met first
    expect(row({ error: "snapped", at: 100, limits: [bend, { ...twist(400), at: 90 }] })).toBe("hinge clear, bus unreadable, bus twist 400°/m at 90 (max 360°/m)");
  });
  it("a slack line's sweep reading says so", () => {
    expect(sweepLines(cablePart(() => ({ bus: cable() })), "assembly", motion)[0].mode).toBe("slack");
  });
  it("is worded in mm of radius, the sweep's in place of the drift", () => {
    expect(lineText({ name: "bus", mode: "slack", length: 72.1, bendRatio: 18.9, minBendRatio: null, minBend: 14.2, minBendLimit: 12 })).toBe("bus 72.10mm, bend R14.2 (min 12.0)");
    expect(lineText({ name: "bus", mode: "slack", length: 72.1, bendRatio: 18.9, minBendRatio: null, minBend: 14.2, minBendLimit: null })).toBe("bus 72.10mm, bend R14.2");
    expect(lineText({ name: "bus", mode: "slack", length: 72.1, bendRatio: null, minBendRatio: null, minBend: null, minBendLimit: 12, clearance: { distance: 3.2, b: "post" } })).toBe("bus 72.10mm, clear 3.20mm of post");
    const bend = { what: "bend", value: 9.8, limit: 12, unit: "mm", ok: false, at: 90 };
    expect(sweepText({ name: "hinge", clear: true, contacts: [], lines: [{ name: "bus", drift: 0, limits: [bend] }] })).toBe("hinge clear, bus bend R9.8 at 90 (min 12.0)");
    expect(sweepText({ name: "hinge", clear: true, contacts: [], lines: [{ name: "bus", drift: 0, limits: [bend], contacts: [{ b: "post", value: 41.5 }] }] })).toContain("(min 12.0), bus touches post at 41.5");
  });
});

describe("sweepText with lines", () => {
  const row = { name: "drive", clear: true, clearance: 0.001, contacts: [], minClearance: null };
  it("appends each line's drift", () => {
    expect(sweepText({ ...row, lines: [{ name: "rope", drift: 0.0312 }], linesSampled: true })).toBe("drive clear, rope drift 0.03mm");
  });
  it("words an unreadable line", () => {
    expect(sweepText({ ...row, lines: [{ name: "rope", error: "x", at: 51 }], linesSampled: true })).toBe("drive clear, rope unreadable");
  });
  it("lineText names the line once in an error", () => {
    expect(lineText({ name: "rope", error: 'line "rope": boom' })).toBe("rope unreadable: boom");
    expect(lineText({ name: "rope", error: "timeout" })).toBe("rope unreadable: timeout");
  });
  it("words a line-only row of a sweep that moves no piece", () => {
    expect(lineSweepText({ name: "drive", lines: [{ name: "rope", drift: 20.5 }], linesSampled: true })).toBe("drive skipped (moves no piece), rope drift 20.50mm");
  });
  it("appends lines to a skipped row too", () => {
    expect(sweepText({ ...row, skipped: "timeout", lines: [{ name: "rope", drift: 0 }] })).toBe("drive skipped (timeout), rope drift 0.00mm");
  });
});
