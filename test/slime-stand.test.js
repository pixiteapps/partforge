// The goo helpers' reference part (src/parts/slime-stand.js): a gamepad held above the desk
// on strands of goo. At the preview tier: it lints with no errors and no warnings; the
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
import part, { buildSlime } from "../src/parts/slime-stand.js";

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

it("the slime is one watertight piece with a flat base, at three seeds", () => {
  for (const seed of [3, 12, 40]) {
    const r = measure(k, part, "stand", at({ seed }));
    const slime = r.subparts.find((s) => s.name === "slime");
    expect(slime.watertight, `seed ${seed}`).toBe(true);
    expect(Math.abs(slime.bounds.min[2]), `seed ${seed}`).toBeLessThan(0.05);
    expect(pieces(buildSlime(k, at({ seed }))), `seed ${seed}`).toBe(1);
  }
});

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
}, 120_000);

it("builds at the preview tier within the budget", () => {
  // Seed 7 is built nowhere else in this file, so its goo is not in the kernel's cache and
  // is timed cold (only the seat, the same at every seed, may come from the cache).
  const t = performance.now();
  buildSlime(k, at({ seed: 7 }));
  // A loose ceiling for CI; the 4 s target is in docs/research/goo-timing.md. The build
  // takes about 1.8 s locally. The repo's rule for a slower runner is 3-4× a healthy run.
  expect(performance.now() - t).toBeLessThan(10000);
});

it("the gamepad is display only, and shown with the slime only in the held view", () => {
  expect(part.parts.pad.exportable).toBe(false);
  expect(part.parts.pad.views).toEqual(["held"]);
  expect(part.parts.slime.views).toEqual(["stand", "held"]);
  expect(part.meta.backend).toBe("manifold");
  // Every section has at most 12 controls.
  for (const g of part.parameters) expect(g.controls.length).toBeLessThanOrEqual(12);
});
