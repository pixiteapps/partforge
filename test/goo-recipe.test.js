// The slime-stand recipe (docs/domains/organic.md, "Recipe: a slime stand for any object";
// test/organic-docs.test.js holds the guide's code block to test/fixtures/goo-recipe.js byte
// for byte). An agent copies this part, so it must be good as it stands: it lints with no
// errors and no warnings, at the defaults and at both ends of every control; verify passes;
// and the slime is one watertight piece with a base at z = 0 (within 0.05 mm) at the print
// tier (the 0.6 mm grid an export uses) at the defaults (seed 1), and at the preview tier
// at seeds 2 and 3. Pieces are counted on the mesh as it is read out and welded as the 3MF
// writer welds it, as in test/slime-stand-print.test.js.
//
// The lid path (`GRIP.lid`, for thin objects) is built from the fixture's own source with
// only its ADAPT blocks replaced: a 14 mm slab tilted 10° (the guide's phone case, thicker).
// Without a lid its slime is in several pieces (goo on top, cut loose by the seat); with
// the guide's lid (15) it is one watertight piece at the print grid (seed 1) and the
// preview grid (seed 2), and with an oversized one (60) at the preview grid (seeds 1 and
// 2): a lid of three seat copies, the guide's first, left the goo on this slab in 8 and 9
// pieces there.
//
// A print build takes about 10 s here and twice that on a CI runner, so every merge builds
// two. The rest at the print grid (seeds 2 and 3, verify, lid 15 at seed 2, lid 60 at
// seeds 1 and 2) run with
//   PARTFORGE_SLOW_TESTS=1 npx vitest run test/goo-recipe.test.js
// Run that after a change to the recipe or to the goo helpers it uses.
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { beforeAll, expect, it } from "vitest";
import { bootManifoldKernel } from "../src/testing/manifold.js";
import { measure, verify } from "../src/oracle.js";
import { lintPart } from "../src/lint.js";
import { exportEdgeFacts } from "../src/framework/geometry/export-edges.js";
import { meshShells } from "./helpers/mesh-topology.js";
import part, { buildSlime } from "./fixtures/goo-recipe.js";

const SLOW = process.env.PARTFORGE_SLOW_TESTS === "1";

// Two kernels, each on its own WebAssembly module: the print grid and the preview grid.
const kernels = {};
beforeAll(async () => {
  kernels.print = await bootManifoldKernel({ quality: "print" });
  kernels.preview = await bootManifoldKernel({ quality: "preview" });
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
// Build at `seed` on the `quality` kernel, read the facts, and free the round's solids (as
// the stand's print test).
function facts(quality, seed, build = buildSlime, defaults = part.defaults) {
  const k = kernels[quality];
  k.beginSubPart(`recipe-${round++}`);
  try {
    const s = build(k, { ...defaults, seed });
    const mesh = s.toMesh();
    const { open, nonManifold } = exportEdgeFacts(mesh.positions, mesh.indices);
    return { pieces: meshShells(mesh.positions, mesh.indices).length, watertight: open === 0 && nonManifold === 0, minZ: s.boundingBox().min[2] };
  } finally {
    k.endSubPart();
    k.sweepCache(); k.sweepCache(); k.sweepCache();
  }
}

// One watertight piece on the desk.
function expectOnePiece(f, label) {
  expect(f.pieces, label).toBe(1);
  expect(f.watertight, label).toBe(true);
  expect(Math.abs(f.minZ), label).toBeLessThanOrEqual(0.05);
}

// A slow case is registered on every run and skipped unless PARTFORGE_SLOW_TESTS=1, so the
// summary counts it as skipped and its name says how to run it.
const slowIt = (slow) => it.skipIf(slow && !SLOW);
const slowName = (name, slow) => (slow ? `${name} (slow: PARTFORGE_SLOW_TESTS=1)` : name);
const builds = [["print", 1], ["preview", 2], ["preview", 3], ["print", 2, true], ["print", 3, true]];
for (const [quality, seed, slow = false] of builds) {
  slowIt(slow)(slowName(`is one watertight piece on the desk at the ${quality} grid, seed ${seed}`, slow), () => {
    expectOnePiece(facts(quality, seed));
  }, quality === "print" ? 120_000 : 30_000);
}

for (const [quality, slow] of [["preview", false], ["print", true]]) {
  slowIt(slow)(slowName(`verifies at the defaults at the ${quality} grid, and its slime is watertight with its base on the desk`, slow), () => {
    const k = kernels[quality];
    expect(verify(k, part).ok).toBe(true);
    const slime = measure(k, part, "stand", part.defaults).subparts.find((s) => s.name === "slime");
    expect(slime.watertight).toBe(true);
  }, 120_000);
}

// The fixture with its four ADAPT blocks replaced by a tilted slab `thick` mm thick and
// `lid`, written to a temporary module whose imports point at this checkout.
async function slab(thick, lid) {
  const src = readFileSync(fileURLToPath(new URL("./fixtures/goo-recipe.js", import.meta.url)), "utf8");
  const tan = Math.tan((10 * Math.PI) / 180), r = thick / 2, H = 85 + r;
  const z = (x, dz = 0) => Math.round((H + x * tan + dz) * 1000) / 1000;
  const corner = (x, y) => `[${x}, ${y}, ${z(x)}]`;
  const anchors = [-56, -28, 0, 28, 56].flatMap((x) => [-16, 16].map((y) => `[${x}, ${y}, ${z(x, -r - 5)}]`));
  const adapt = `const OBJECT = { kind: "union", children: [
  { kind: "triangle", a: ${corner(-75, -36)}, b: ${corner(75, -36)}, c: ${corner(75, 36)}, r: ${r} },
  { kind: "triangle", a: ${corner(-75, -36)}, b: ${corner(75, 36)}, c: ${corner(-75, 36)}, r: ${r} },
] };
const ANCHORS = [${anchors.join(", ")}];
const FEET = { x: 0, y: 0, rx: 71, ry: 36, count: 8 };
const GRIP = { r: 18, drop: 8, lid: ${lid} };

`;
  const entry = (sub) => pathToFileURL(fileURLToPath(new URL(sub, import.meta.url))).href;
  const out = (src.slice(0, src.indexOf("const OBJECT =")) + adapt + src.slice(src.indexOf("const PREVIEW =")))
    .replace('"partforge/geometry"', JSON.stringify(entry("../src/framework/geometry/polygon.js")))
    .replace('"partforge/organic"', JSON.stringify(entry("../src/framework/domains/organic/index.js")));
  expect(out.split("ADAPT").length).toBe(3);   // the header and ADAPT 1's comment are left
  const file = join(mkdtempSync(join(tmpdir(), "goo-recipe-")), `slab-${thick}-${lid}.js`);
  writeFileSync(file, out);
  return import(pathToFileURL(file).href);
}

it("a thin slab with no lid leaves loose goo on top (the failure the lid is for)", async () => {
  const mod = await slab(14, 0);
  expect(facts("preview", 1, mod.buildSlime, mod.default.defaults).pieces).toBeGreaterThan(1);
}, 30_000);

const lids = [[15, "print", 1], [15, "preview", 2], [60, "preview", 1], [60, "preview", 2],
  [15, "print", 2, true], [60, "print", 1, true], [60, "print", 2, true]];
for (const [lid, quality, seed, slow = false] of lids) {
  slowIt(slow)(slowName(`a 14 mm slab with lid ${lid} is one watertight piece on the desk at the ${quality} grid, seed ${seed}`, slow), async () => {
    const mod = await slab(14, lid);
    expectOnePiece(facts(quality, seed, mod.buildSlime, mod.default.defaults));
  }, quality === "print" ? 120_000 : 30_000);
}
