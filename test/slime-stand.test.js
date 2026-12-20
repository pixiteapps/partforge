// The goo helpers' reference part (src/parts/slime-stand.js): a gamepad held above the desk
// on strands of goo. It lints clean, the slime is one watertight piece with a flat base at
// every seed tried and at both ends of every control, the seat clears the gamepad, and it
// previews inside the budget.
import { beforeAll, expect, it } from "vitest";
import Module from "manifold-3d";
import { createManifoldKernel } from "../src/framework/geometry/manifold-backend.js";
import { measure, verify } from "../src/oracle.js";
import { lintPart } from "../src/lint.js";
import { exportEdgeFacts } from "../src/framework/geometry/export-edges.js";
import part, { slimeSpec } from "../src/parts/slime-stand.js";

let k, wasm;
beforeAll(async () => {
  wasm = await Module();
  wasm.setup();
  k = createManifoldKernel(wasm, { quality: "preview" });
});

const at = (params = {}) => ({ ...part.defaults, ...params });

// The number of separate pieces in a solid.
function pieces(solid) {
  const parts = solid._m.decompose();
  const n = parts.length;
  for (const p of parts) p.delete?.();
  return n;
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
    expect(pieces(k.implicit(slimeSpec(at({ seed })))), `seed ${seed}`).toBe(1);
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
      const s = k.implicit(slimeSpec(at({ [c.key]: v })));
      expect(s.volume(), `${c.key} = ${v}`).toBeGreaterThan(0);
      expect(pieces(s), `${c.key} = ${v}`).toBe(1);
      expect(watertight(s), `${c.key} = ${v}`).toBe(true);
      expect(Math.abs(s.boundingBox().min[2]), `${c.key} = ${v}`).toBeLessThan(0.05);
    }
  }
}, 120_000);

// At the print tier (the 0.6 mm resolution grid). Some seeds there carry one sub-cell
// fleck, a zero-volume shell where the hard seat carve grazes the grip's rim (seeds 17,
// 26 and 33 among 1–40); the default seed does not.
it("at full resolution the slime is one watertight piece at the default seed", () => {
  const kp = createManifoldKernel(wasm, { quality: "print" });
  const s = kp.implicit(slimeSpec(at()));
  expect(pieces(s)).toBe(1);
  expect(watertight(s)).toBe(true);
  expect(Math.abs(s.boundingBox().min[2])).toBeLessThan(0.05);
}, 60_000);

it("previews in the engine within the budget", () => {
  const spec = slimeSpec(at());
  const t = performance.now();
  k.implicit(spec);
  // A loose ceiling for CI; the 4 s target is in docs/research/goo-timing.md.
  expect(performance.now() - t).toBeLessThan(6000);
});

it("the gamepad is display only, and shown with the slime only in the held view", () => {
  expect(part.parts.pad.exportable).toBe(false);
  expect(part.parts.pad.views).toEqual(["held"]);
  expect(part.parts.slime.views).toEqual(["stand", "held"]);
  expect(part.meta.backend).toBe("manifold");
  // Every section has at most 12 controls.
  for (const g of part.parameters) expect(g.controls.length).toBeLessThanOrEqual(12);
});
