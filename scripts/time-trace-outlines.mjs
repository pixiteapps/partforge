// How many outlines can a traced document hold before a part built from it is
// slow? Dev-only; nothing runs this at build time. It sets MANY_OUTLINES in
// src/framework/trace/index.js (the count over which `partforge trace` warns).
//
//   node scripts/time-trace-outlines.mjs          Manifold, then OCCT in a second process
//
// A synthetic image (discs of two colours on a ground of a third) is traced to
// about 200, 600 and 2,000 outlines. Each colour and the silhouette is then
// fetched with k.vector2d and extruded, as a multi-colour part does.
// The two kernels must not boot in one process, hence the second process.
import { spawnSync } from "node:child_process";
import { traceImage } from "../src/framework/trace/index.js";

const SIDE = 1024;
const COLORS = [{ name: "ground", hex: "#17120f" }, { name: "a", hex: "#d9692a" }, { name: "b", hex: "#f3e2a8" }];
const RGB = [[0x17, 0x12, 0x0f], [0xd9, 0x69, 0x2a], [0xf3, 0xe2, 0xa8]];

function discs(perSide) {
  const data = new Uint8Array(SIDE * SIDE * 4);
  const pitch = SIDE / perSide, r = pitch * 0.32;
  for (let y = 0; y < SIDE; y++) {
    for (let x = 0; x < SIDE; x++) {
      const gx = Math.floor(x / pitch), gy = Math.floor(y / pitch);
      const dx = x + 0.5 - (gx + 0.5) * pitch, dy = y + 0.5 - (gy + 0.5) * pitch;
      const c = dx * dx + dy * dy < r * r ? 1 + ((gx + gy) % 2) : 0;
      data.set([...RGB[c], 255], (y * SIDE + x) * 4);
    }
  }
  return { width: SIDE, height: SIDE, data };
}

const backend = process.argv[2] ?? "manifold";
const boot = backend === "occt"
  ? (await import("../src/testing/occt.js")).bootOcctKernel
  : (await import("../src/testing/manifold.js")).bootManifoldKernel;

console.log(`\n${backend}`);
console.log("discs/side  outlines  points   trace ms   vector2d+extrude ms (all colours + silhouette)");
for (const perSide of [10, 17, 32]) {
  let t = performance.now();
  const { document, totals } = traceImage(discs(perSide), { source: "discs.png", colors: COLORS, widthMm: 200, minFeatureMm: 1 });
  const traceMs = performance.now() - t;
  const k = await boot({ vectors: { art: document } });
  t = performance.now();
  let volume = 0;
  for (const shape of Object.keys(document.shapes)) volume += k.vector2d("art", { shape }).extrude({ h: 1 }).volume();
  const buildMs = performance.now() - t;
  console.log(`${String(perSide).padStart(10)}  ${String(totals.outlines).padStart(8)}  ${String(totals.points).padStart(6)}  ${traceMs.toFixed(0).padStart(9)}   ${buildMs.toFixed(0).padStart(9)}   (volume ${volume.toFixed(0)} mm³)`);
}

if (backend === "manifold") {
  const r = spawnSync(process.execPath, [process.argv[1], "occt"], { stdio: "inherit" });
  process.exitCode = r.status ?? 1;
}
