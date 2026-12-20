// The goo helpers' reference part (src/parts/slime-stand.js): a gamepad held above the desk
// on strands of goo. At the preview tier: it lints with no errors and no warnings, at the
// defaults and at both ends of every control (and at the thinnest and thickest strands at
// full flatness); Flatness redraws only the strands, and at 0 they are the round tubes; the
// slime is one watertight piece with a base at z = 0 (within 0.05 mm) at seeds 3, 12 and
// 40, and at both ends of every control at the default seed; verify passes; the seat
// clears the gamepad; and it builds inside the preview budget. The print tier is in
// test/slime-stand-print.test.js.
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

const at = (params = {}) => ({ ...part.defaults, ...params });

// The number of closed shells in the solid's mesh as an export reads it out (a second
// piece, or a void inside one, each counts).
function pieces(solid) {
  return meshShells(solid.toMesh().positions).length;
}

// The solid's mesh, welded as the 3MF writer welds it, has no open or non-manifold edge
// (the same test measure's watertight fact uses).
function watertight(solid) {
  const mesh = solid.toMesh();
  const { open, nonManifold } = exportEdgeFacts(mesh.positions, mesh.indices);
  return open === 0 && nonManifold === 0;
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
  for (const seed of [3, 12, 40]) {
    const r = measure(k, part, "stand", at({ seed }));
    const slime = r.subparts.find((s) => s.name === "slime");
    expect(slime.watertight, `seed ${seed}`).toBe(true);
    expect(Math.abs(slime.bounds.min[2]), `seed ${seed}`).toBeLessThan(0.05);
    expect(pieces(buildSlime(k, at({ seed }))), `seed ${seed}`).toBe(1);
  }
}, 100_000);   // about 23 s locally (three measures and three builds); 4× for a slower runner

it("verify passes at the defaults", () => {
  expect(verify(k, part).ok).toBe(true);
});

it("the seat clears the gamepad", () => {
  const r = measure(k, part, "held", at());
  expect(r.subparts.map((s) => s.name).sort()).toEqual(["pad", "slime"]);
  expect(r.overlaps).toEqual([]);
});

it("builds at both ends of every control", () => {
  const controls = part.parameters.flatMap((g) => g.controls);
  expect(controls.length).toBe(Object.keys(part.defaults).length);
  for (const c of controls) {
    for (const v of [c.min, c.max]) {
      const s = buildSlime(k, at({ [c.key]: v }));
      expect(s.volume(), `${c.key} = ${v}`).toBeGreaterThan(0);
      expect(pieces(s), `${c.key} = ${v}`).toBe(1);
      expect(watertight(s), `${c.key} = ${v}`).toBe(true);
      expect(Math.abs(s.boundingBox().min[2]), `${c.key} = ${v}`).toBeLessThan(0.05);
    }
  }
}, 500_000);   // about 122 s locally (30 builds, with branches); 4× for a slower runner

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
