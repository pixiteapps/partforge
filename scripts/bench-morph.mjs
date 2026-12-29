// scripts/bench-morph.mjs: how long preparing a forge for the morph animation takes.
// Usage: node scripts/bench-morph.mjs <preview.glb>...   (Node 24)
// For each preview: its triangles before and after splitting, the median wall-clock
// time of prepareShape over 5 runs, and the median time of one Grow frame's field
// and surface at k = 0.5. The app skips the goo ending above LIMITS.prepareMs.
import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { decodePreviewGlb } from "../src/framework/gltf/decode-preview.js";
import { cadAppearance } from "../src/framework/materials/resolve.js";
import { LIMITS, N } from "../src/framework/morph/constants.js";
import { growField } from "../src/framework/morph/field.js";
import { createNets } from "../src/framework/morph/nets.js";
import { prepareShape } from "../src/framework/morph/prepare.js";

const PREPARE_RUNS = 5;
const FRAME_RUNS = 60;

const paths = process.argv.slice(2);
if (!paths.length) {
  console.error("usage: node scripts/bench-morph.mjs <preview.glb>...");
  process.exit(1);
}

// Runs `work` a number of times; returns its median time in ms and its last result.
function time(runs, work) {
  const times = [];
  let result;
  for (let run = 0; run < runs; run++) {
    const start = performance.now();
    result = work(run);
    times.push(performance.now() - start);
  }
  times.sort((a, b) => a - b);
  return { ms: times[runs >> 1], worst: times[runs - 1], result };
}

const nets = createNets();
const field = new Float32Array(N ** 3);
const rows = [];
for (const path of paths) {
  const { meshes: decoded } = await decodePreviewGlb(await readFile(path));
  const meshes = decoded.map(({ positions, normals, indices, display }) => ({
    positions, normals, indices, color: cadAppearance(display).color,
  }));
  const prepare = time(PREPARE_RUNS, () => prepareShape(meshes));
  const frame = time(FRAME_RUNS, (run) => {
    growField(prepare.result, 0.5, run / 60, field);
    return nets.run(field, prepare.result.bend);
  });
  rows.push({
    forge: basename(path, ".glb"),
    triangles: decoded.reduce((sum, mesh) => sum + mesh.triangles, 0),
    prepared: prepare.result.meshes.reduce((sum, mesh) => sum + mesh.positions.length / 9, 0),
    "prepare ms": +prepare.ms.toFixed(0),
    "worst ms": +prepare.worst.toFixed(0),
    "frame ms": +frame.ms.toFixed(1),
    "over limit": prepare.ms > LIMITS.prepareMs,
  });
}
console.table(rows);
