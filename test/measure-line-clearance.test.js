// measure()'s pose clearance reading for declared lines: skipped on the quick lap, on its own
// budget (LINE_CLEARANCE_BUDGET_MS on measure's clock), each piece indexed at most once per
// call however many lines query it, and every index freed on every path.
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const counts = vi.hoisted(() => ({ built: 0, freed: 0 }));
vi.mock("../src/framework/collide/world.js", async (importOriginal) => {
  const real = await importOriginal();
  return {
    ...real,
    buildIndex: (...a) => { counts.built++; return real.buildIndex(...a); },
    disposeIndexes: (list) => { const all = [...list]; counts.freed += all.length; return real.disposeIndexes(all); },
  };
});

import { bootManifoldKernel } from "../src/testing.js";
import { measure } from "../src/framework/oracle/measure.js";
import { verify } from "../src/framework/oracle/verify.js";
import { lineContactsPart } from "./fixtures/line-contacts-fixture.js";

let k;
beforeAll(async () => { k = await bootManifoldKernel(); });
beforeEach(() => { counts.built = 0; counts.freed = 0; });

const NO_SWEEPS = { sweeps: false, handles: false };
// two lines on the same rope, neither allowing a piece: three pieces queried by each
const twoLines = () => {
  const base = lineContactsPart({ postIn: 1, allow: [] });
  return { ...base, lines: { rope: { on: "drive", allow: [] }, rope2: { on: "drive", line: "rope", allow: [] } } };
};

describe("the pose clearance reading", () => {
  it("indexes each piece once for two lines, and frees every index", () => {
    const r = measure(k, twoLines(), "assembly", {}, NO_SWEEPS);
    expect(r.lines.map((l) => l.clearance?.b)).toEqual([expect.any(String), expect.any(String)]);
    // drum, pulley, post once each, plus one tube per line
    expect(counts.built).toBe(3 + 2);
    expect(counts.freed).toBe(counts.built);
  });

  it("is not read on the quick lap, and the lineContacts gate is withheld", () => {
    const part = lineContactsPart({ postIn: 1 });
    const gated = { ...part, verify: { ...part.verify, expect: { _view: { lineContacts: "0" } } } };
    // jobs.js's quick inspect: no min wall, no pair distances, no sweeps
    const r = measure(k, gated, "assembly", {}, { minWall: false, gaps: false, sweeps: false });
    expect(r.lines).toHaveLength(1);
    expect(r.lines[0]).not.toHaveProperty("clearance");
    expect(r.lines[0].clearanceError).toBeUndefined();
    expect(counts.built).toBe(0);
    const v = verify(k, gated, { view: "assembly", quick: true, seed: { params: {}, result: r } });
    const c = v.cases[0].checks.find((x) => x.metric === "lineContacts");
    expect(c).toMatchObject({ status: "skip", pass: null, unevaluated: true });
    expect(v.ok).toBe(null);
  });

  it("stops at its budget with clearanceError timeout, freeing what it built", () => {
    // a clock that moves 2.5 s on every read: the budget is spent before the first piece
    let t = 0;
    const now = () => (t += 2500);
    const r = measure(k, twoLines(), "assembly", {}, { ...NO_SWEEPS, now });
    for (const l of r.lines) {
      expect(l.clearanceError).toBe("timeout");
      expect(l).not.toHaveProperty("clearance");
    }
    expect(counts.freed).toBe(counts.built);
  });

  it("a spent budget withholds the gate; a line with nothing to query spends none", () => {
    let t = 0;
    const now = () => (t += 2500);
    const part = twoLines();
    const gated = { ...part, lines: { rope: { on: "drive", allow: ["drum", "pulley", "post"] }, rope2: { on: "drive", line: "rope", allow: ["drum", "pulley", "post"] } },
      verify: { expect: { _view: { lineContacts: "0" } } } };
    const r = measure(k, gated, "assembly", {}, { ...NO_SWEEPS, now });
    // every piece allowed: nothing to read, so no budget is spent and nothing times out
    expect(r.lines.map((l) => l.clearance)).toEqual([null, null]);
    const timed = measure(k, part, "assembly", {}, { ...NO_SWEEPS, now });
    const v = verify(k, { ...part, verify: { expect: { _view: { lineContacts: "0" } } } },
      { view: "assembly", quick: true, seed: { params: {}, result: timed } });
    expect(v.cases[0].checks.find((x) => x.metric === "lineContacts")).toMatchObject({ status: "skip", unevaluated: true });
  });
});
