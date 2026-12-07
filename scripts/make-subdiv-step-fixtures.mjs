// scripts/make-subdiv-step-fixtures.mjs — regenerate test/fixtures/subdiv-step-meshes.json,
// the fallback meshes test/step-subdiv-occt.test.js hands the OCCT worker's export-step job.
// They are what production hands it: the Manifold worker's mesh-subparts job (each sub-part
// built in its export pose and meshed at print quality). Manifold cannot share a process
// with OCCT, hence a script. Coordinates are rounded to 4 decimals to keep the file small.
// Usage: node scripts/make-subdiv-step-fixtures.mjs
import { writeFileSync } from "node:fs";
import { bootManifoldKernel } from "../src/testing/manifold.js";
import { handle } from "../src/framework/jobs.js";
import { CASES } from "../test/fixtures/subdiv-step-parts.js";

const OUT = "test/fixtures/subdiv-step-meshes.json";
const k = await bootManifoldKernel({ quality: "print" });

const round = (x) => Math.round(x * 1e4) / 1e4 || 0;
const out = {};
for (const [key, { part, view, parts }] of Object.entries(CASES)) {
  const posts = [];
  await handle(k, part, { type: "mesh-subparts", jobId: 1, parts, view, params: {}, quality: "print" }, (m) => posts.push(m));
  const done = posts.find((m) => m.type === "subpart-meshes");
  if (!done) throw new Error(`${key}: ${JSON.stringify(posts.find((m) => m.type === "error"))}`);
  out[key] = {};
  for (const [name, { positions, indices }] of Object.entries(done.meshes)) {
    out[key][name] = { positions: Array.from(positions, round), indices: Array.from(indices) };
    console.log(`${key}/${name}: ${indices.length / 3} triangles`);
  }
}
writeFileSync(OUT, `${JSON.stringify(out)}\n`);
console.log(`wrote ${OUT}`);
process.exit(0);
