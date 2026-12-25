// The goo helpers' reference part (src/parts/slime-stand.js): a gamepad held above the desk
// on strands of goo. At the preview tier: it lints with no errors and no warnings, at the
// defaults and at both ends of every control (and at the thinnest and thickest strands at
// full flatness); Flatness redraws only the strands, and at 0 they are the round tubes; the
// slime is one watertight piece with a base at z = 0 (within 0.05 mm) at seeds 3, 12 and
// 40, and at the control ends that have failed before (`ENDS` below); verify passes; the
// seat clears the gamepad; and it builds inside the preview budget. The print tier is in
// test/slime-stand-print.test.js.
//
// Each build takes about 4 s here and twice that on a CI runner, so every merge builds only
// the ends that have failed before. Both ends of every control at the default seed (34
// builds, about 2 minutes here) run with
//   PARTFORGE_SLOW_TESTS=1 npx vitest run test/slime-stand.test.js
// Run that after a change to the part or to the goo helpers it uses.
import { beforeAll, expect, it } from "vitest";
import { bootManifoldKernel } from "../src/testing/manifold.js";
import { measure, verify } from "../src/oracle.js";
import { lintPart } from "../src/lint.js";
import { exportEdgeFacts } from "../src/framework/geometry/export-edges.js";
import { meshShells } from "./helpers/mesh-topology.js";
import { implicitDistance } from "../src/framework/geometry/implicit/distance.js";
import part, { buildSlime, layout, slimeSpec, padNode } from "../src/parts/slime-stand.js";

let k;
beforeAll(async () => {
  k = await bootManifoldKernel({ quality: "preview" });
});

const SLOW = process.env.PARTFORGE_SLOW_TESTS === "1";

const at = (params = {}) => ({ ...part.defaults, ...params });

// Build the slime at `params` once and read off what the tests check: the volume, the
// number of closed shells in its mesh as an export reads it out (a second piece, or a void
// inside one, each counts), whether that mesh, welded as the 3MF writer welds it, has no
// open or non-manifold edge (the test measure's watertight fact uses), and its lowest z.
function facts(params) {
  const s = buildSlime(k, at(params));
  const mesh = s.toMesh();
  const { open, nonManifold } = exportEdgeFacts(mesh.positions, mesh.indices);
  return {
    volume: s.volume(),
    pieces: meshShells(mesh.positions, mesh.indices).length,
    watertight: open === 0 && nonManifold === 0,
    minZ: s.boundingBox().min[2],
  };
}

it("lints with no errors and no warnings", () => {
  const { errors, warnings } = lintPart(part);
  expect(errors).toEqual([]);
  expect(warnings).toEqual([]);
});

it("lints clean at both ends of every control, and at the thinnest and thickest strands", () => {
  const lintAt = (over) => lintPart({ ...part, defaults: at(over) });
  const cases = [
    ...part.parameters.flatMap((g) => g.controls).flatMap((c) => [{ [c.key]: c.min }, { [c.key]: c.max }]),
    { waist: 1.5, flat: 1 }, { waist: 5, flat: 1 },
  ];
  for (const over of cases) {
    const { errors, warnings } = lintAt(over);
    expect(errors, JSON.stringify(over)).toEqual([]);
    expect(warnings, JSON.stringify(over)).toEqual([]);
  }
}, 60_000);

it("Flatness redraws only the strands and branches, from their own generators; at 0 they are round", () => {
  const round = layout(at({ flat: 0 })), flat = layout(at({ flat: 1 }));
  // Every other field of the layout is the same at any flatness.
  for (const key of ["top", "bottom", "web", "sheets", "puddle", "contact", "drips", "balls"]) {
    expect(JSON.stringify(flat[key]), key).toBe(JSON.stringify(round[key]));
  }
  expect(round.strands).toEqual(round.web.strands);
  expect(flat.branches.length).toBe(round.branches.length);
  expect(round.branches.every((b) => b.tube.kind === "tube")).toBe(true);
  expect(flat.branches.every((b) => b.tube.kind === "union")).toBe(true);
  expect(flat.branches.map((b) => b.sheets)).toEqual(round.branches.map((b) => b.sheets));
  expect(flat.strands.length).toBe(flat.web.strands.length);
  expect(flat.strands.every((s) => s.kind === "union" && s.children.every((c) => c.kind === "tube"))).toBe(true);
  // The melt holds the sectioned strands, not the round ones.
  expect(slimeSpec(at()).root.children[0].children.slice(0, flat.strands.length)).toEqual(flat.strands);
});

it("Branches add only branches: at 0 the spec is the one without them, and the rest stays put", () => {
  for (const seed of [3, 12, 26, 40]) {
    const none = layout(at({ seed, branches: 0 })), some = layout(at({ seed, branches: 16 }));
    expect(none.branches, `seed ${seed}`).toEqual([]);
    expect(some.branches.length, `seed ${seed}`).toBeGreaterThan(0);
    for (const key of ["top", "bottom", "strands", "sheets", "puddle", "contact", "drips", "balls"]) {
      expect(JSON.stringify(some[key]), `${key}, seed ${seed}`).toBe(JSON.stringify(none[key]));
    }
    for (const key of ["strands", "sheets", "junctions"]) expect(some.web[key], `web.${key}, seed ${seed}`).toEqual(none.web[key]);
    // The spec at 0 is the spec as it was before branches (no node added, none moved).
    const spec0 = slimeSpec(at({ seed, branches: 0 }));
    const melt = spec0.root.children[0].children, crisp = spec0.root.children.slice(1);
    expect(melt.length).toBe(none.strands.length + 1 + none.puddle.length + none.drips.length);
    expect(crisp.length).toBe(none.sheets.length + none.balls.length);
  }
});

it("every kept branch stays 4 mm off the pad, and it goes in crisp with its films", () => {
  const pad = implicitDistance(padNode());
  for (const seed of [3, 12, 40]) {
    const L = layout(at({ seed, branches: 16, flat: 0 }));
    for (const b of L.branches) for (const q of b.tube.points) expect(pad(q[0], q[1], q[2])).toBeGreaterThanOrEqual(4);
    const spec = slimeSpec(at({ seed, branches: 16 }));
    const crisp = layout(at({ seed, branches: 16 })).branches.flatMap((b) => [b.tube, ...b.sheets]);
    expect(spec.root.children.slice(-crisp.length)).toEqual(crisp);
    // The melt holds no branch.
    expect(spec.root.children[0].children.length).toBe(slimeSpec(at({ seed, branches: 0 })).root.children[0].children.length);
  }
});

it("the slime is one watertight piece with a flat base, at three seeds", () => {
  // Measure's own facts at the default seed (its build is the one verify reuses below).
  const slime = measure(k, part, "stand", at()).subparts.find((s) => s.name === "slime");
  expect(slime.watertight).toBe(true);
  expect(Math.abs(slime.bounds.min[2])).toBeLessThan(0.05);
  for (const seed of [3, 12, 40]) {
    const f = facts({ seed });
    expect(f.pieces, `seed ${seed}`).toBe(1);
    expect(f.watertight, `seed ${seed}`).toBe(true);
    expect(Math.abs(f.minZ), `seed ${seed}`).toBeLessThan(0.05);
  }
}, 60_000);   // about 13 s locally (three builds and a measure); 4× for a slower runner

it("verify passes at the defaults", () => {
  expect(verify(k, part).ok).toBe(true);
});

it("the seat clears the gamepad", () => {
  const r = measure(k, part, "held", at());
  expect(r.subparts.map((s) => s.name).sort()).toEqual(["pad", "slime"]);
  expect(r.overlaps).toEqual([]);
});

const controls = part.parameters.flatMap((g) => g.controls);
const lo = (key) => controls.find((c) => c.key === key).min;
const hi = (key) => controls.find((c) => c.key === key).max;

// The control ends every merge builds: the ones that have failed before, each at a seed
// where the failure showed. At the preview grid a closed bubble shows sooner than at the
// print grid, so these stay here and not in the print file.
const ENDS = [
  // The lowest Gooeyness (3). At 2, the old minimum, this seed closes a bubble in the goo at
  // the preview grid (seeds 5 and 8 too; at the print grid none of the three does).
  { seed: 2, gooeyness: lo("gooeyness") },
  // The lowest Gooeyness with the most droop. With branches melted into the goo instead
  // of joined crisp, this seed closes a 37 mm³ bubble at the preview grid (not at print).
  { seed: 38, gooeyness: lo("gooeyness"), droop: hi("droop") },
  // The most branches; the thinnest strands (their necks floored at two preview cells);
  // and no clearance, where the seat cut meets the goo.
  { branches: hi("branches") }, { waist: lo("waist") }, { clearance: lo("clearance") },
];

it("has one control for every default", () => {
  expect(controls.length).toBe(Object.keys(part.defaults).length);
});

// A slow case is registered on every run and skipped unless PARTFORGE_SLOW_TESTS=1, so the
// summary counts it as skipped and its name says how to run it.
const slowIt = (slow) => it.skipIf(slow && !SLOW);
const slowName = (name, slow) => (slow ? `${name} (slow: PARTFORGE_SLOW_TESTS=1)` : name);
const cases = [...ENDS.map((c) => [c, false]), ...controls.flatMap((c) => [{ [c.key]: c.min }, { [c.key]: c.max }]).map((c) => [c, true])];
for (const [c, slow] of cases) {
  slowIt(slow)(slowName(`is one watertight piece with a flat base at ${JSON.stringify(c)}`, slow), () => {
    const f = facts(c);
    expect(f.volume).toBeGreaterThan(0);
    expect(f.pieces).toBe(1);
    expect(f.watertight).toBe(true);
    expect(Math.abs(f.minZ)).toBeLessThan(0.05);
  }, 30_000);   // about 4 s locally; 4× a CI runner's 8 s
}

it("builds at the preview tier within the budget", () => {
  // Seed 7 is built nowhere else in this file, so its goo is not in the kernel's cache and
  // is timed cold (only the seat, the same at every seed, may come from the cache).
  const t = performance.now();
  buildSlime(k, at({ seed: 7 }));
  // A loose ceiling for CI; the 4 s target is in docs/research/goo-timing.md. The build
  // takes about 4.9 s locally here (3.4-3.5 s in a fresh process) since branches came in
  // (10 by default; 2.5 s fresh without them, about 1.8 s with round strands). The repo's
  // rule for a slower runner is 3-4× a healthy run.
  expect(performance.now() - t).toBeLessThan(16000);
});

it("the gamepad is display only, and shown with the slime only in the held view", () => {
  expect(part.parts.pad.exportable).toBe(false);
  expect(part.parts.pad.views).toEqual(["held"]);
  expect(part.parts.slime.views).toEqual(["stand", "held"]);
  expect(part.meta.backend).toBe("manifold");
  // Every section has at most 12 controls.
  for (const g of part.parameters) expect(g.controls.length).toBeLessThanOrEqual(12);
});
