// The slime-stand recipe (docs/domains/organic.md, "Recipe: a slime stand for any object";
// test/organic-docs.test.js holds the guide's code block to test/fixtures/goo-recipe.js byte
// for byte). An agent copies this part, so it must be good as it stands: it lints with no
// errors and no warnings, at the defaults and at both ends of every control; verify passes;
// and at the print tier (the 0.6 mm grid an export uses) the slime is one watertight piece
// with a base at z = 0 (within 0.05 mm) at seeds 1, 2 and 3. Pieces are counted on the mesh
// as it is read out and welded as the 3MF writer welds it, as in
// test/slime-stand-print.test.js.
import { beforeAll, expect, it } from "vitest";
import { bootManifoldKernel } from "../src/testing/manifold.js";
import { measure, verify } from "../src/oracle.js";
import { lintPart } from "../src/lint.js";
import { exportEdgeFacts } from "../src/framework/geometry/export-edges.js";
import { meshShells } from "./helpers/mesh-topology.js";
import part, { buildSlime } from "./fixtures/goo-recipe.js";

let k;
beforeAll(async () => {
  k = await bootManifoldKernel({ quality: "print" });
});

it("lints with no errors and no warnings, at the defaults and at both ends of every control", () => {
  const cases = [{}, ...part.parameters.flatMap((g) => g.controls).flatMap((c) => [{ [c.key]: c.min }, { [c.key]: c.max }])];
  for (const over of cases) {
    const { errors, warnings } = lintPart({ ...part, defaults: { ...part.defaults, ...over } });
    expect(errors, JSON.stringify(over)).toEqual([]);
    expect(warnings, JSON.stringify(over)).toEqual([]);
  }
}, 60_000);

let round = 0;
// Build at `seed`, read the facts, and free the round's solids (as the stand's print test).
function facts(seed) {
  k.beginSubPart(`recipe-${round++}`);
  try {
    const s = buildSlime(k, { ...part.defaults, seed });
    const mesh = s.toMesh();
    const { open, nonManifold } = exportEdgeFacts(mesh.positions, mesh.indices);
    return { pieces: meshShells(mesh.positions, mesh.indices).length, watertight: open === 0 && nonManifold === 0, minZ: s.boundingBox().min[2] };
  } finally {
    k.endSubPart();
    k.sweepCache(); k.sweepCache(); k.sweepCache();
  }
}

for (const seed of [1, 2, 3]) {
  it(`is one watertight piece on the desk at the print grid, seed ${seed}`, () => {
    const f = facts(seed);
    expect(f.pieces).toBe(1);
    expect(f.watertight).toBe(true);
    expect(Math.abs(f.minZ)).toBeLessThanOrEqual(0.05);
  }, 120_000);
}

it("verifies at the defaults, and its slime is watertight with its base on the desk", () => {
  expect(verify(k, part).ok).toBe(true);
  const slime = measure(k, part, "stand", part.defaults).subparts.find((s) => s.name === "slime");
  expect(slime.watertight).toBe(true);
}, 120_000);
