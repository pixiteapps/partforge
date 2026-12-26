// docs/domains/wiring.md holds its claims to the code, as kinematics-docs.test.js does for its
// guide. The reader is an agent with nothing else to go by, so what it shows must be what the
// code does:
// - every runnable ```js block is executed, in order, in one scope; a top-level statement
//   followed by `// <value>` must deep-equal that value, read from the guide's own text;
// - every message in the Errors block is produced, verbatim, by a real call, and is a
//   SpecError with code "SPEC";
// - the numbers in the tables and the prose are what the report says;
// - the part snippet lints clean and passes verify, and the worked example's excerpt is quoted
//   from src/parts/cable-arm.js line for line.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, test, vi } from "vitest";
import { harness, serviceLoop, throughBore, wrap } from "../src/framework/domains/wiring/index.js";
import { limb } from "../src/framework/domains/kinematics/index.js";
import { bootManifoldKernel } from "../src/testing.js";
import { verify } from "../src/framework/oracle/verify.js";
import { lintPart } from "../src/lint.js";

const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const guide = read("../docs/domains/wiring.md");
const flat = guide.replace(/\s+/g, " "); // prose, wherever its lines break
const fences = (lang) => [...guide.matchAll(new RegExp("```" + lang + "\\n([\\s\\S]*?)```", "g"))].map((m) => m[1]);
const RAD = Math.PI / 180;

// A block that opens with a part's key is an excerpt, not a script.
const isExcerpt = (b) => /^(lines|path): /.test(b);
const scripts = fences("js").filter((b) => !isExcerpt(b)).map((b) => b.split("\n").filter((l) => !/^import /.test(l)).join("\n"));
const HELPERS = { harness, serviceLoop, throughBore, wrap };
/** The guide's scripts run in one scope: `checked`, what each annotated statement gave beside what the guide says, and the helpers they define. */
function runGuide() {
  const checked = [];
  const check = (src, actual, text) => checked.push({ src, actual, expected: new Function(`return (${text});`)() });
  const body = scripts.join("\n").split("\n").map((line) => {
    const m = /^([^\s/].*?;)\s*\/\/ (.*)$/.exec(line);
    return m && !/^(const|let) /.test(m[1]) ? `check(${JSON.stringify(m[1])}, (${m[1].slice(0, -1)}), ${JSON.stringify(m[2])});` : line;
  }).join("\n");
  const scope = new Function(...Object.keys(HELPERS), "check", `${body}\nreturn { CABLES, wire, bore, waist };`)(...Object.values(HELPERS), check);
  return { checked, ...scope };
}
const { checked, CABLES, wire, bore, waist } = runGuide();
const bus = (h) => h.report().runs.bus;

test("every runnable example in the guide returns the value it shows", () => {
  expect(checked).toHaveLength(7); // a parse change that drops one fails here
  for (const { src, actual, expected } of checked) expect(actual, src).toEqual(expected);
  // and none of the examples is a cable past its limits, anywhere in its joint's travel
  for (const [make, angles] of [[wire, [0, 30, 60, 90]], [bore, [-90, 0, 90]], [waist, [-90, 0, 90]]]) {
    const all = angles.map((q) => bus(make(q)));
    for (const r of all) expect(r.limits.filter((l) => !l.ok)).toEqual([]);
    expect(new Set(all.map((r) => r.length)).size).toBe(1);
  }
});

// --- the numbers in the prose ---------------------------------------------------------------

/** The guide's hinge with its clips `far` mm out, their dirs leaned `lean` degrees toward bulge, the angle told as `sign` times the real one. */
const hinge = (elbow, { far = 30, range = [0, 90], lean = 0, sign = 1, center = [0, 0, 0], frame, ...x } = {}) => {
  const c = Math.cos(lean * RAD), s = Math.sin(lean * RAD);
  return harness({
    cables: CABLES,
    clips: { a: { at: [-far, -8, 0], dir: [c, -s, 0] }, b: { frame: "fore", at: [far, -8, 0], dir: [c, s, 0] } },
    runs: { bus: { cable: "signal", path: ["a", serviceLoop({ frame, center, axis: [0, 0, 1], angle: sign * elbow, range: sign < 0 ? [-range[1], -range[0]] : range, bulge: [0, -1, 0], ...x }), "b"] } },
  }, { fore: { at: [0, 0, 0], rotate: { axis: "z", deg: elbow } }, other: { at: [0, 0, 0] } });
};

test("the clip table is what the helper finds", () => {
  const rows = [...guide.matchAll(/^\| (\d+) mm \| 0 to (\d+) \| (.+?) \| (\d+) mm \| ([\d.]+)(, fails)? \|$/gm)];
  expect(rows).toHaveLength(5);
  for (const [row, far, hi, how, length, bend, fails] of rows) {
    const lean = how === "none" ? 0 : (how.includes("away") ? -1 : 1) * parseFloat(how);
    const loop = bus(hinge(0, { far: +far, range: [0, +hi], lean })).segments[0];
    expect(loop.length.toFixed(0), row).toBe(length);
    expect(loop.over.minBend.toFixed(1), row).toBe(bend);
    expect(loop.over.minBend < CABLES.signal.minBendMoving, row).toBe(!!fails);
  }
});

test("the lean's two vectors give the table's 83 mm, and a dir against the travel is told so", () => {
  const dirs = /`dir: (\[.+?\])` on `a` and `dir: (\[.+?\])` on `b`/.exec(flat).slice(1).map((v) => JSON.parse(v));
  const loop = (...[da, db]) => bus(harness({
    cables: CABLES,
    clips: { a: { at: [-40, -8, 0], dir: da }, b: { frame: "fore", at: [40, -8, 0], dir: db } },
    runs: { bus: { cable: "signal", path: ["a", serviceLoop({ center: [0, 0, 0], axis: [0, 0, 1], angle: 0, range: [0, 120], bulge: [0, -1, 0] }), "b"] } },
  }, { fore: { at: [0, 0, 0], rotate: { axis: "z", deg: 0 } } })).segments[0];
  expect(loop(...dirs)).toMatchObject({ flipAt: null });
  expect(loop(...dirs).length.toFixed(0)).toBe("83");
  expect(loop(...dirs).over.minBend).toBeGreaterThan(CABLES.signal.minBendMoving);
  // `b` leaned toward bulge as `a` is: no gain at all
  expect(loop(dirs[0], [0.97, -0.26, 0]).length).toBeGreaterThan(200);
  // nothing beside these clips says which way the cable goes
  expect(() => loop([-1, 0, 0], [-1, 0, 0])).toThrow(/point each dir the way the cable travels/);
});

test("a lid that closes over its base: the lengths the guide gives", () => {
  expect(flat).toContain("40 mm out from a hinge midway between them and 50 mm apart, the example's cable needs 97 mm to open by 110°, and 194 mm when they are 16 mm apart");
  for (const [apart, length] of [[50, "97"], [16, "194"]]) for (const q of [-110, -40, 0]) {
    const lid = bus(harness({
      cables: CABLES,
      clips: { base: { at: [-40, -apart / 2, 0], dir: [1, 0, 0] }, lid: { frame: "lid", at: [-40, apart / 2, 0], dir: [-1, 0, 0] } },
      runs: { bus: { cable: "signal", path: ["base", serviceLoop({ center: [0, 0, 0], axis: [0, 0, 1], angle: q, range: [-110, 0], bulge: [1, 0, 0] }), "lid"] } },
    }, { lid: { at: [0, 0, 0], rotate: { axis: "z", deg: q } } }));
    expect(lid.length.toFixed(0)).toBe(length);
    expect(lid.limits.filter((l) => !l.ok)).toEqual([]);
  }
});

test("a length that is given hides a wrong sign, as the guide warns", () => {
  const spread = (o) => new Set([10, 45, 80].map((q) => bus(hinge(q, o)).length)).size;
  expect(spread({ sign: -1, length: 90 })).toBe(1);
  expect(spread({ sign: -1 })).toBe(3);
});

test("a bend point misses the cable by what the guide says", () => {
  expect(flat).toContain("at `minBend: 5` it misses by 2 mm at 90°, 8 mm at 135° and 52 mm at 170°");
  for (const [turn, miss] of [[90, 2], [135, 8], [170, 52]]) {
    const u = [Math.cos(turn * RAD), Math.sin(turn * RAD), 0];
    const h = harness({
      cables: { c: { d: 2, minBend: 5 } },
      clips: { p: { at: [-100, 0, 0] }, corner: { at: [0, 0, 0] }, q: { at: u.map((c) => 100 * c) } },
      runs: { bus: { cable: "c", path: ["p", "corner", "q"] } },
    });
    // the cable is nearest the corner on the turn's own bisector, which has a sample every 10° or finer
    const near = Math.min(...h.lineInfo().lines.bus.points.map((q) => Math.hypot(...q)));
    expect(Math.abs(near - miss), `${turn}°`).toBeLessThan(0.5);
  }
});

test("a wrong sign, or a center off the axis, changes the length; on a bore it does not", () => {
  const spread = (make) => { const l = [10, 45, 80].map((q) => bus(make(q)).length); return Math.max(...l) - Math.min(...l); };
  expect(spread((q) => hinge(q))).toBeLessThan(0.002);
  expect(spread((q) => hinge(q, { sign: -1 }))).toBeGreaterThan(1);
  expect(spread((q) => hinge(q, { center: [3, 0, 0] }))).toBeGreaterThan(0.01);
  const roll = (q) => harness({
    cables: CABLES,
    clips: { a: { at: [0, 0, 0], dir: [0, 1, 0] }, b: { frame: "tool", at: [0, 125, 0], dir: [0, 1, 0] } },
    runs: { bus: { cable: "signal", path: ["a", throughBore({ angle: -q, range: [-90, 90] }), "b"] } },
  }, { tool: { at: [0, 0, 0], rotate: { axis: "y", deg: q } } });
  expect(spread(roll)).toBe(0);
  expect(bus(roll(45)).limits.every((l) => l.ok)).toBe(true);
});

/** A wrap with the housing's clip `turn` of a turn round from the hub's. */
const coil = (inner, outer, half, turn, { turns, d = 4, angle = 0, flip = 1, minBendMoving = 5, sign = 1 } = {}) => {
  const q = 2 * Math.PI * turn;
  return bus(harness({
    cables: { c: { d, minBend: 5, minBendMoving } },
    clips: {
      housing: { at: [outer * Math.cos(q), outer * Math.sin(q), 0], dir: [flip * Math.sin(q), -flip * Math.cos(q), 0] },
      hub: { frame: "table", at: [inner, 0, 0], dir: [0, -flip, 0] },
    },
    runs: { bus: { cable: "c", path: ["housing", wrap({ center: [0, 0, 0], axis: [0, 0, 1], angle: sign * angle, range: [-half, half], inner, outer, turns }), "hub"] } },
  }, { table: { at: [0, 0, 0], rotate: { axis: "z", deg: angle } } }));
};

test("the wrap's prose: spacing, turns and which way it winds", () => {
  const quarters = [0, 0.25, 0.5, 0.75];
  const over = (...a) => coil(...a).segments[0].over;
  const most = (inner, outer, half) => Math.max(...quarters.flatMap((t) => [2, 3, 4, 5, 6, 7, 8].map((turns) => {
    try { return over(inner, outer, half, t, { turns }).spacing; } catch { return 0; } // too few turns for the range
  })));
  expect(flat).toContain("(at most 3.3 mm, whatever the turns) and 20 to 60 leave 9 to 25 mm");
  expect(most(20, 40, 90).toFixed(1)).toBe("3.3");
  // the extremes are not at quarter turns
  const wide = Array.from({ length: 48 }, (_, i) => over(20, 60, 90, i / 48).spacing);
  expect([Math.min(...wide).toFixed(0), Math.max(...wide).toFixed(0)]).toEqual(["9", "25"]);
  expect(flat).toContain("radii 10 to 20 never leave more than about 0.7 mm");
  expect(most(10, 20, 180).toFixed(1)).toBe("0.7");

  expect(flat).toContain("1 turn above bends to 7.4 mm at one end of the range, and `turns: 2` to 21.5 mm");
  expect(coil(20, 60, 90, 0).segments[0]).toMatchObject({ turns: 1, auto: true });
  expect(over(20, 60, 90, 0).minBend.toFixed(1)).toBe("7.4");
  expect(over(20, 60, 90, 0, { turns: 2 }).minBend.toFixed(1)).toBe("21.5");

  // against its dirs the kink is a half turn; either cure in the guide clears it
  expect(coil(20, 60, 90, 0.25, { flip: -1 }).kink.angle).toBeCloseTo(180, 3);
  expect(coil(20, 60, 90, 0.25, { flip: -1, turns: -2 }).limits.find((l) => l.what === "kink")?.ok ?? true).toBe(true);
  expect(coil(20, 60, 90, 0.25).kink).toBe(null);
  // and a wrong sign changes the length
  expect(new Set([-40, 0, 40].map((angle) => coil(20, 60, 90, 0.25, { angle }).length)).size).toBe(1);
  expect(new Set([-40, 0, 40].map((angle) => coil(20, 60, 90, 0.25, { angle, sign: -1 }).length)).size).toBe(3);
});

test("a limb on a parent needs the parent's frames too", () => {
  expect(guide).toContain("`[baseFrames, arm]`");
  const baseFrames = { base: { at: [0, 0, 10] } };
  const arm = limb("arm", { parent: "base", toward: [0, 1, 0], bendToward: [0, 0, -1], joints: ["elbow"], lengths: [50] }).pose({ bend: { elbow: 20 } }, baseFrames);
  const def = { cables: CABLES, clips: { a: { frame: "arm.elbow", at: [0, 10, 0] }, b: { frame: "arm.elbow", at: [0, 30, 0] } }, runs: { bus: { cable: "signal", path: ["a", "b"] } } };
  expect(bus(harness(def, [baseFrames, arm])).length).toBe(20);
  expect(() => harness(def, arm)).toThrow('unknown frame "base"');
});

// --- errors -----------------------------------------------------------------------------------

test("every error message in the guide is the code's own, a SpecError with code SPEC", () => {
  const straight = ({ cable = CABLES.signal, clips = {}, path = ["a", "b"] } = {}, frames) => harness({
    cables: { signal: cable },
    ports: { board: { at: [-50, 0, 0], dir: [1, 0, 0] } },
    clips: { a: { at: [0, 0, 0], dir: [1, 0, 0] }, b: { at: [40, 0, 0], dir: [1, 0, 0] }, ...clips },
    runs: { bus: { cable: "signal", path } },
  }, frames);
  const arm = { fore: { at: [0, 0, 0] } };
  const triggers = [
    () => straight({ cable: { d: 4 } }),
    () => straight({ clips: { b: { frame: "fore", at: [40, 0, 0], dir: [1, 0, 0] } } }),
    () => straight({ clips: { b: { frame: "fore", at: [40, 0, 0], dir: [1, 0, 0] } } }, arm),
    () => straight({ path: ["a", "b", "c"] }),
    () => straight({ path: ["a", "board", "b"] }),
    () => straight({ clips: { corner: { at: [10, 0, 0] }, c: { at: [10, 40, 0] } }, path: ["a", "corner", "c"] }),
    () => straight({ clips: { corner: { at: [20, 0, 0] } }, path: ["a", "corner", throughBore({ angle: 0, range: [-90, 90] }), "b"] }),
    () => harness({ cables: CABLES, ports: { spare: { at: [0, 0, 0], dir: [1, 0, 0], access: 20 } }, runs: {} }),
    () => hinge(45, { frame: "other" }),
    () => hinge(45, { lean: -70, length: 70, range: [0, 45] }),
    () => hinge(45, { length: 55 }),
    () => hinge(45, { range: [0, 240] }),
    () => harness({ cables: CABLES, clips: { a: { at: [-30, 0, 0], dir: [1, 0, 0] }, b: { at: [30, 0, 5], dir: [1, 0, 0] } }, runs: { bus: { cable: "signal", path: ["a", serviceLoop({ center: [0, 0, 0], axis: [0, 0, 1], angle: 0, range: [0, 90], bulge: [0, -1, 0] }), "b"] } } }),
    () => straight({ clips: { b: { at: [40, 5, 0], dir: [1, 0, 0] } }, path: ["a", throughBore({ angle: 0, range: [-90, 90] }), "b"] }),
    () => coil(20, 40, 90, 0.25, { turns: 1 }),
    () => coil(20, 60, 90, 0.25, { angle: 120 }),
    () => serviceLoop({ center: [0, 0, 0], axis: [0, 0, 1], angle: 0, range: [90, 0], bulge: [0, -1, 0] }),
  ];
  const produced = triggers.map((f) => {
    try { f(); } catch (e) {
      expect([e.name, e.code], e.message).toEqual(["SpecError", "SPEC"]);
      return e.message;
    }
    return `no throw: ${f}`;
  });
  expect(fences("text")).toHaveLength(1);
  expect(fences("text")[0].trim().split("\n")).toEqual(produced);
});

// --- the part a reader copies -------------------------------------------------------------------

describe("the `lines` snippet, on the guide's own harness", () => {
  const snippet = new Function(`return ({ ${fences("js").find((b) => b.startsWith("lines: "))} });`)();
  // the arms stop short of the clips' line: folded, the loop cuts the corner between them
  const part = {
    meta: { title: "Hinge", units: "mm" },
    parameters: [{ id: "pose", title: "Pose", description: "The hinge.", controls: [{ key: "elbow", label: "Elbow", unit: "°", min: 0, max: 90, step: 1, description: "The elbow's angle." }] }],
    defaults: { elbow: 45 },
    derive: (p) => ({ wiring: wire(p.elbow) }),
    parts: {
      upper: { label: "Upper arm", build: (k) => k.box({ min: [-70, -3, -4], max: [-26, 3, 4] }), views: { assembly: (s) => s } },
      fore: { label: "Forearm", build: (k) => k.box({ min: [26, -3, -4], max: [70, 3, 4] }), views: { assembly: (s, p) => s.rotateZ(p.elbow) } },
    },
    views: { assembly: { label: "Assembly" } },
    ...snippet,
  };
  let k;
  beforeAll(async () => { k = await bootManifoldKernel(); });

  test("lints with only the warning for the port the guide gives no access", () => {
    const { errors, warnings } = lintPart(part);
    expect(errors).toEqual([]);
    expect(warnings.map((f) => f.rule)).toEqual(["connector-no-access"]);
    expect(warnings[0].message).toContain('port "motor"');
  });

  test("passes the four gates it declares", () => {
    // verify() reads its budgets off Date.now: on a stopped clock a loaded machine finishes every reading
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now());
    let report;
    try { report = verify(k, part, { view: "assembly", deadline: Infinity }); } finally { clock.mockRestore(); }
    const { checks } = report.cases[0];
    const gates = Object.fromEntries(checks.filter((c) => c.metric in snippet.verify.expect._view).map((c) => [c.metric, c.status]));
    expect(gates).toEqual({ lineLimits: "pass", lineContacts: "pass", lineDrift: "pass", sweepContacts: "pass" });
  });
});

test("the worked example is quoted from src/parts/cable-arm.js", () => {
  const src = read("../src/parts/cable-arm.js");
  const source = new Set(src.split("\n").map((l) => l.trim()));
  const lines = fences("js").find((b) => b.startsWith("path: ")).split("\n").map((l) => l.trim()).filter(Boolean);
  expect(lines.length).toBeGreaterThan(8);
  for (const line of lines) expect(source.has(line), line).toBe(true);
  for (const code of ["harness(routing(p), arm)", "const RISE =", "const HUB =", "lineLimits: 0, lineContacts: 0, lineDrift: \"<=0.01\", sweepContacts: 0"]) expect(src).toContain(code);
});

test("the guide is self-contained: the import line, the example and its page", () => {
  expect(guide).toContain('import { harness, serviceLoop, throughBore, wrap } from "partforge/wiring";');
  expect(read("../docs/AUTHORING-PARTS.md")).toContain("[`docs/domains/wiring.md`](domains/wiring.md)");
  expect(read("../cable-arm.html")).toContain("/src/app-cable-arm.js");
});
