// The wiring reference part (src/parts/cable-arm.js): one cable from a board connector to a
// wrist connector through three moving joints. What is held here is what the part is meant to
// teach: nothing rebuilds while it moves, the cable keeps its length at every pose, clears every
// piece it passes, and the two mistakes a reader is likeliest to make are caught.
import { beforeAll, describe, expect, it, vi } from "vitest";
import part, { routing } from "../src/parts/cable-arm.js";
import { bootManifoldKernel } from "../src/testing.js";
import { measure } from "../src/framework/oracle/measure.js";
import { verify } from "../src/framework/oracle/verify.js";
import { lintPart } from "../src/lint.js";
import { resolveParams } from "../src/framework/part-model.js";
import { probePoses } from "../src/framework/pose-probe.js";
import { harness } from "../src/framework/domains/wiring/index.js";
import { cpuMs } from "./helpers/cpu-pace.js";

let k;
beforeAll(async () => { k = await bootManifoldKernel(); });

// What one verify() may cost, on the calibration machine's clock (helpers/cpu-pace.js). It costs
// about 5050 here, after the test before it has warmed the code up. An app's first verify costs a
// tenth more and is cut off at 7000 (below), which is about 6300 warm.
const VERIFY_CPU_MS = 6300;
const SLOW = 120_000;   // a verify on a slow runner takes longer than vitest's 30 s
const JOINTS = { waist: [-90, 90], elbow: [0, 110], roll: [-90, 90] };
// verify() reads its budgets off Date.now. On a stopped clock a slow machine finishes every
// reading a fast one does, so the verdict is the part's and not the machine's.
// It says nothing about how long that takes: "leaves an inspect time to finish" holds that.
const verified = (p) => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now());
  try { return verify(k, p, { deadline: Infinity }); } finally { clock.mockRestore(); }
};
const view = (v) => Object.fromEntries(v.cases[0].checks.map((c) => [c.metric, c]));

/** The part with its harness declared differently: `change` gets the declaration and edits it. */
const rewired = (change) => ({
  ...part,
  derive: (p) => {
    const d = part.derive(p), def = routing(p);
    change(def, p);
    return { ...d, wiring: harness(def, d.arm) };
  },
});

describe("cable-arm", () => {
  it("lints clean", () => {
    const r = lintPart(part);
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([]);
  });

  it("verifies over every joint's whole travel", () => {
    expect(part.verify.expect).toEqual({ _view: { lineLimits: 0, lineContacts: 0, lineDrift: "<=0.01", sweepContacts: 0 } });
    expect(Object.values(part.verify.sweeps).map((s) => s.param).sort()).toEqual(Object.keys(JOINTS).sort());
    expect(Object.values(part.lines).flatMap((l) => l.allow ?? [])).toEqual([]);

    const r = measure(k, part, "assembly", {}, { now: () => 0 });
    expect(r.sweeps).toHaveLength(3);
    for (const row of r.sweeps) {
      // The arm sits on the turntable and turns with it: touching, never pressing in.
      expect(row.contacts.filter((c) => !c.allowed), row.name).toEqual([]);
      for (const l of row.lines) expect(l, `${row.name} ${l.name}`).toMatchObject({ contacts: [] });
    }
    const v = verified(part);
    expect(v.cases.flatMap((c) => c.checks).filter((c) => c.status === "fail")).toEqual([]);
    expect(v.ok).toBe(true);
  }, SLOW);

  // A default verify() stops its sweeps 6 s in and its line readings 1 s later; past that the line
  // gates are withheld and ok is null. The clock is stopped so that every reading is made and paid for.
  it("leaves an inspect time to finish", () => {
    const t0 = cpuMs();
    verified(part);
    const ms = cpuMs() - t0;
    expect(ms).toBeLessThan(VERIFY_CPU_MS);
  }, SLOW);

  it("keeps every cable limit with all three joints at their ends together", () => {
    const lengths = [];
    for (const waist of [-90, 0, 90]) for (const elbow of [0, 55, 110]) for (const roll of [-90, 0, 90]) {
      const { cable } = resolveParams(part, { waist, elbow, roll }).d.wiring.report().runs;
      expect(cable.limits.filter((l) => !l.ok), `${waist} ${elbow} ${roll}`).toEqual([]);
      expect(cable.limits.map((l) => l.what).sort()).toEqual(["bend", "flip", "kink", "range", "twist"]);
      lengths.push(cable.length);
    }
    expect(Math.max(...lengths) - Math.min(...lengths)).toBeLessThan(0.01);
  });

  it("rebuilds nothing while a joint moves", () => {
    for (const [joint, ends] of Object.entries(JOINTS)) {
      const [a, b] = ends.map((v) => probePoses(part, "assembly", { [joint]: v }));
      expect([...a.keys()].sort()).toEqual(["base", "forearm", "turntable", "upperArm", "wrist"]);
      for (const name of a.keys()) {
        expect(a.get(name).trusted, name).toBe(true);
        expect(b.get(name).baseHash, `${joint} ${name}`).toBe(a.get(name).baseHash);
      }
    }
  });

  it("catches an elbow angle given with the wrong sign", () => {
    const bad = rewired((def, p) => {
      const loop = def.runs.cable.path.find((s) => s.crossing === "serviceLoop");
      loop.angle = -p.elbow;
      loop.range = [-110, 0];
    });
    const v = verified(bad);
    expect(v.ok).not.toBe(true);
    expect(view(v).lineDrift.status).toBe("fail");
  }, SLOW);

  it("names the cable and the bend when the cable is stiffer than the arm allows", () => {
    const stiff = rewired((def) => { def.cables.signal.minBendMoving = 60; });
    const gate = view(verified(stiff)).lineLimits;
    expect(gate.status).toBe("fail");
    expect(gate.note).toMatch(/cable/);
    expect(gate.note).toMatch(/bend/);
  }, SLOW);

  it("derives a new pose in under 5 ms once the loop is sized", () => {
    const pose = (i) => ({ ...part.defaults, waist: -80 + i * 7.3, elbow: 3 + i * 4.7, roll: 85 - i * 6.1 });
    for (let i = 0; i < 20; i++) part.derive(pose(i));
    const ms = Array.from({ length: 9 }, (_, i) => {
      const t0 = cpuMs();
      part.derive(pose(i + 0.5));
      return cpuMs() - t0;
    }).sort((a, b) => a - b);
    expect(ms[4]).toBeLessThan(5);
  });
});
