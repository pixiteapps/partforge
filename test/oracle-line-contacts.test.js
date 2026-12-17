// A declared line's clearance to the part's pieces (oracle/line-contacts.js): at the measured
// pose (measure().lines[i].clearance) and along each sweep (row.lines[i].minClearance,
// contacts, clearanceSamples). The fixture is a capstan drive with a post by its free span.
import { beforeAll, describe, expect, it } from "vitest";
import { bootManifoldKernel } from "../src/testing.js";
import { measure } from "../src/framework/oracle/measure.js";
import { runSweeps, SWEEP_REBUILD_STEPS } from "../src/framework/oracle/sweep.js";
import { lineBudget, LINE_SWEEP_SAMPLES } from "../src/framework/oracle/lines.js";
import { lineClearance, inContact, LINE_CONTACTS_MAX } from "../src/framework/oracle/line-contacts.js";
import { buildIndex, disposeIndexes } from "../src/framework/collide/world.js";
import { CONTACT_EPS } from "../src/framework/collide/pairs.js";
import { readLine, normalizeLines } from "../src/framework/lines/read.js";
import { lineContactsPart, makeDrive, POST_R, ROPE_D, POST_AWAY_MM } from "./fixtures/line-contacts-fixture.js";
import { collideBar } from "./fixtures/collide-bar.js";

let k;
beforeAll(async () => { k = await bootManifoldKernel(); });

const AWAY = POST_AWAY_MM - POST_R - ROPE_D / 2;
const rowOf = (part) => runSweeps(k, part, "assembly")[0];

describe("lineClearance", () => {
  const box = (lo, hi) => {
    const positions = [];
    for (const x of [lo[0], hi[0]]) for (const y of [lo[1], hi[1]]) for (const z of [lo[2], hi[2]]) positions.push(x, y, z);
    // two triangles a face, enough for a distance query
    const indices = [0, 1, 3, 0, 3, 2, 4, 6, 7, 4, 7, 5, 0, 4, 5, 0, 5, 1, 2, 3, 7, 2, 7, 6, 0, 2, 6, 0, 6, 4, 1, 5, 7, 1, 7, 3];
    return { positions: new Float32Array(positions), indices: new Uint32Array(indices) };
  };
  const reading = { name: "rope", d: 1, closed: false, points: [[0, 0, 0], [10, 0, 0]] };
  const decl = { name: "rope", clearance: 0, allow: ["near"] };

  it("throws for a line with no centreline: no tube was checked, which is not clear", () => {
    const pieces = new Map([["far", buildIndex(box([0, 5, -1], [10, 6, 1]))]]);
    try {
      for (const points of [[], [[1, 1, 1]], [[1, 1, 1], [1, 1, 1]]]) {
        expect(() => lineClearance({ ...reading, points }, decl, pieces, new Map(), ["far"])).toThrow(/no centreline/);
      }
      // with no piece left to query nothing is checked either way: still null
      expect(lineClearance({ ...reading, points: [] }, decl, pieces, new Map(), ["near"])).toBe(null);
    } finally { disposeIndexes(pieces.values()); }
  });

  it("is the nearest piece not allowed, with the point on it; null when none is left", () => {
    const pieces = new Map([["near", buildIndex(box([0, 1, -1], [10, 2, 1]))], ["far", buildIndex(box([0, 5, -1], [10, 6, 1]))]]);
    try {
      const c = lineClearance(reading, decl, pieces, new Map(), ["near", "far"]);
      expect(c.b).toBe("far");
      expect(c.distance).toBeGreaterThan(4.4);
      expect(c.distance).toBeLessThan(4.6);
      expect(c.at[1]).toBeCloseTo(5, 5);
      // a piece the mats exclude is not queried
      expect(lineClearance(reading, decl, pieces, new Map([["far", null]]), ["near", "far"])).toBe(null);
      // nor one not named
      expect(lineClearance(reading, decl, pieces, new Map(), ["near"])).toBe(null);
      // placed by its matrix: moved 3 mm towards the line
      const m = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, -3, 0, 1];
      expect(lineClearance(reading, decl, pieces, new Map([["far", m]]), ["far"]).distance).toBeLessThan(1.6);
    } finally { disposeIndexes(pieces.values()); }
  });
  it("never reads a gap larger than the round rope's, whichever way the piece faces the tube's flats", () => {
    // a wide plate whose near face is 0.2 mm off the rope's surface, turned about the rope
    const r = reading.d / 2, gap = 0.2;
    const pieces = new Map([["plate", buildIndex(box([0, r + gap, -5], [10, r + gap + 1, 5]))]]);
    try {
      for (let deg = 0; deg < 360; deg += 7.5) {
        const c = Math.cos((deg * Math.PI) / 180), s = Math.sin((deg * Math.PI) / 180);
        const m = [1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, 0, 0, 1];
        const { distance } = lineClearance(reading, { ...decl, allow: [] }, pieces, new Map([["plate", m]]), ["plate"]);
        expect(distance).toBeLessThanOrEqual(gap + 1e-6);
        expect(distance).toBeGreaterThan(gap - 0.036 * r);
      }
    } finally { disposeIndexes(pieces.values()); }
  });
  it("inContact: within the line's clearance, or CONTACT_EPS at 0", () => {
    expect(inContact(null, decl)).toBe(false);
    expect(inContact({ distance: CONTACT_EPS }, decl)).toBe(true);
    expect(inContact({ distance: 2 * CONTACT_EPS }, decl)).toBe(false);
    expect(inContact({ distance: 0.5 }, { ...decl, clearance: 0.5 })).toBe(true);
    expect(inContact({ distance: 0.6 }, { ...decl, clearance: 0.5 })).toBe(false);
  });
  it("throws for a line with no diameter", () => {
    const pieces = new Map([["far", buildIndex(box([0, 5, -1], [10, 6, 1]))]]);
    try {
      expect(() => lineClearance({ ...reading, d: null }, decl, pieces, new Map(), ["far"])).toThrow(/diameter/);
    } finally { disposeIndexes(pieces.values()); }
  });
});

describe("measure().lines[i].clearance", () => {
  it("post away: the post is nearest, about 20 mm less the radii", () => {
    const c = measure(k, lineContactsPart({ postIn: 0 }), "assembly").lines[0].clearance;
    expect(c.b).toBe("post");
    expect(Math.abs(c.distance - AWAY)).toBeLessThan(0.15);
    expect(c.at).toHaveLength(3);
  });
  it("post in: touching", () => {
    const c = measure(k, lineContactsPart({ postIn: 1 }), "assembly").lines[0].clearance;
    expect(c.b).toBe("post");
    expect(c.distance).toBeLessThanOrEqual(CONTACT_EPS);
  });
  it("no allowed piece is queried, and an unknown name is ignored", () => {
    const all = measure(k, lineContactsPart({ postIn: 0, allow: ["drum", "pulley", "post"] }), "assembly").lines[0];
    expect(all.clearance).toBe(null);
    const c = measure(k, lineContactsPart({ postIn: 0, allow: ["drum", "pulley", "nope"] }), "assembly").lines[0].clearance;
    expect(c.b).toBe("post");
  });
  it("is the same reading the line and the pieces give when read by hand", () => {
    const part = lineContactsPart({ postIn: 0, allow: [] });
    const c = measure(k, part, "assembly").lines[0].clearance;
    expect(["drum", "pulley"]).toContain(c.b);
    expect(c.distance).toBeLessThanOrEqual(CONTACT_EPS);
    // the reading by hand: drum at the identity, the rope read off derive
    const r = readLine({ drive: makeDrive(0) }, normalizeLines(part)[0]);
    const drum = buildIndex(k.cylinder({ r: 6.5, h: 12, center: true }).toMesh());
    try {
      expect(lineClearance(r, normalizeLines(part)[0], new Map([["drum", drum]]), new Map(), ["drum"]).distance).toBeLessThanOrEqual(CONTACT_EPS);
    } finally { disposeIndexes([drum]); k.cleanup?.(); }
  });
  it("adds nothing to a part with no lines", () => {
    expect("lines" in measure(k, collideBar, "assembly")).toBe(false);
  });
});

describe("sweep rows' line clearance", () => {
  it("post away: no contacts, the post the nearest, every sample read", () => {
    const row = rowOf(lineContactsPart({ postIn: 0 }));
    const l = row.lines[0];
    expect(l.contacts).toEqual([]);
    expect(l.minClearance.b).toBe("post");
    expect(l.minClearance.distance).toBeGreaterThan(AWAY - 1);
    expect(typeof l.minClearance.value).toBe("number");
    expect(l.clearanceSamples).toBe(LINE_SWEEP_SAMPLES);
    expect(l.clearanceError).toBeUndefined();
  });
  it("post in: the post is a contact and the nearest", () => {
    const l = rowOf(lineContactsPart({ postIn: 1 })).lines[0];
    expect(l.contacts[0].b).toBe("post");
    expect(l.contacts[0].distance).toBeLessThanOrEqual(CONTACT_EPS);
    expect(l.contacts[0].at).toHaveLength(3);
    expect(typeof l.contacts[0].value).toBe("number");
    expect(l.minClearance.b).toBe("post");
  });
  it("allow: [] names the drum and the pulley, each once", () => {
    const l = rowOf(lineContactsPart({ postIn: 0, allow: [] })).lines[0];
    expect(l.contacts.map((c) => c.b).sort()).toEqual(["drum", "pulley"]);
  });
  it("an unknown name in allow is ignored", () => {
    const l = rowOf(lineContactsPart({ postIn: 0, allow: ["drum", "pulley", "nope"] })).lines[0];
    expect(l.contacts).toEqual([]);
    expect(l.minClearance.b).toBe("post");
  });
  it("a clearance past the post's distance makes it a contact", () => {
    const l = rowOf(lineContactsPart({ postIn: 0, clearance: AWAY + 1 })).lines[0];
    expect(l.contacts.map((c) => c.b)).toEqual(["post"]);
  });
  it("caps contacts at LINE_CONTACTS_MAX", () => {
    const base = lineContactsPart({ postIn: 0, allow: [] });
    const parts = { ...base.parts };
    for (let i = 0; i < LINE_CONTACTS_MAX + 1; i++) {
      parts[`peg${i}`] = { label: `Peg ${i}`, build: (kk) => kk.cylinder({ r: 6.5, h: 12, center: true }), views: { assembly: (s) => s } };
    }
    const l = rowOf({ ...base, parts }).lines[0];
    expect(l.contacts).toHaveLength(LINE_CONTACTS_MAX);
    expect(l.contactsCapped).toBe(true);
  });
  it("a spent clearance budget: the clearance reading is \"timeout\", the lengths still read", () => {
    let t = 0;
    const base = lineContactsPart({ postIn: 1 });
    const slow = { ...base, derive: (p) => { t += 10; return base.derive(p); } };
    const [row] = runSweeps(k, slow, "assembly", {}, { now: () => t, clearanceBudget: lineBudget({ now: () => t, ms: 0 }) });
    const l = row.lines[0];
    expect(l.error).toBeUndefined();
    expect(l.drift).toBeTypeOf("number");
    expect(l.clearanceError).toBe("timeout");
  });
  it("the clearance walk runs on its own budget, never the length one", () => {
    // a length budget that never stops, a clearance budget already spent
    const lengths = { run: (fn) => fn(() => false) };
    const spent = { run: (fn) => fn(() => true) };
    const l = runSweeps(k, lineContactsPart({ postIn: 1 }), "assembly", {}, { lineBudget: lengths, clearanceBudget: spent })[0].lines[0];
    expect(l.drift).toBeTypeOf("number");
    expect(l.clearanceError).toBe("timeout");
    expect(l.clearanceSamples).toBe(0);
  });
  it("the clearance walks run after every row's lengths: heavy clearance work starves no length reading", () => {
    // A clock that only a placement moves (10 ms a call): the length pass is derive only and
    // costs nothing on it, while each clearance walk places the pieces at every sample and so
    // costs about a second of it. Under the old order (each row's walk right after its lengths,
    // on one budget) row 2's lengths timed out. Eight sweeps, a third piece the rope
    // is checked against; under the default budgets every row's lengths read, and the
    // clearance budget runs out a row or two in.
    let t = 0;
    const base = lineContactsPart({ postIn: 0, allow: ["drum", "pulley"] });
    const parts = Object.fromEntries(Object.entries(base.parts).map(([name, sp]) => [name, { ...sp, views: {
      assembly: (...a) => { t += 10; return sp.views.assembly(...a); },
    } }]));
    const sweeps = {};
    for (let i = 0; i < 8; i++) sweeps[`s${i}`] = { param: "motorAngle" };
    const part = { ...base, parts, verify: { sweeps, expect: { _view: { lineDrift: "<=1" } } } };
    const rows = runSweeps(k, part, "assembly", {}, { now: () => t });
    expect(rows).toHaveLength(8);
    for (const r of rows) {
      expect(r.lines[0].error).toBeUndefined();
      expect(r.lines[0].drift).toBeTypeOf("number");
    }
    expect(rows[0].lines[0].clearanceError).toBeUndefined();
    expect(rows[7].lines[0].clearanceError).toBe("timeout");
  });
  it("a line that allows every piece reads nothing and errs nothing", () => {
    const l = rowOf(lineContactsPart({ postIn: 1, allow: ["drum", "pulley", "post"] })).lines[0];
    expect(l).toMatchObject({ minClearance: null, contacts: [], clearanceSamples: 0 });
    expect(l.clearanceError).toBeUndefined();
  });
  it("a sweep that moves no piece reads the line against the pieces at the measured pose", () => {
    const base = lineContactsPart({ postIn: 0, allow: [] });
    const fixed = { ...base, parts: {
      ...base.parts,
      drum: { ...base.parts.drum, views: { assembly: (s) => s } },
      pulley: { ...base.parts.pulley, views: { assembly: (s) => s.translate([120, 0, 0]) } },
    } };
    const r = measure(k, fixed, "assembly");
    expect(r.sweeps).toEqual([]);
    const l = r.lineSweeps[0].lines[0];
    expect(l.contacts.map((c) => c.b).sort()).toEqual(["drum", "pulley"]);
    expect(l.clearanceSamples).toBe(LINE_SWEEP_SAMPLES);
  });
  it("a sweep that rebuilds reads the line at its rebuild steps", () => {
    // the post stands POST_AWAY_MM off the rope and grows: it reaches the rope only once its
    // radius passes about POST_AWAY_MM - ROPE_D / 2, so the start mesh (postR 2) never touches
    const base = lineContactsPart({ postIn: 0 });
    const reach = POST_AWAY_MM - ROPE_D / 2;
    const part = {
      ...base,
      parameters: [{ ...base.parameters[0], controls: [...base.parameters[0].controls, { key: "postR", label: "Post r", min: 1, max: 25, step: 0.1, description: "Post radius." }] }],
      defaults: { ...base.defaults, postR: 2 },
      parts: { ...base.parts, post: { ...base.parts.post, build: (kk, p) => kk.cylinder({ r: p.postR, h: 20, center: true }) } },
      verify: { sweeps: { grow: { param: "postR" } } },
    };
    const [row] = runSweeps(k, part, "assembly");
    expect(row.rebuilds).toBe(true);
    const l = row.lines[0];
    expect(l.clearanceSamples).toBe(SWEEP_REBUILD_STEPS);
    expect(l.contacts).toHaveLength(1);
    expect(l.contacts[0].b).toBe("post");
    // the first rebuild step in contact, read on that step's mesh: past the reach, and within
    // one step of it (the steps are (25 - 1) / (SWEEP_REBUILD_STEPS - 1) apart)
    const step = 24 / (SWEEP_REBUILD_STEPS - 1);
    expect(l.contacts[0].value).toBeGreaterThan(reach - 0.1);
    expect(l.contacts[0].value).toBeLessThan(reach + step + 0.1);
    // the nearest approach is at the largest post, and the start mesh's gap is the clear one
    expect(l.minClearance.value).toBeGreaterThan(reach);
  });
});
