// scripts/bench-implicit.mjs — times each engine stage on the reference fixtures.
// Usage: node scripts/bench-implicit.mjs [--core on|off|both] [--only name,name]   (Node 24; default both, every case)
// Times are CPU milliseconds.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { compileImplicit } from "../src/framework/geometry/implicit/index.js";
import { planLeaves, evaluateLeaves } from "../src/framework/geometry/implicit/sparse.js";
import { meshStore } from "../src/framework/geometry/implicit/mesher.js";
import { meshStoreOwners } from "../src/framework/geometry/implicit/mesher-owners.js";
import { cutCreases, untangle } from "../src/framework/geometry/implicit/crease.js";
import { cleanupMesh, CLEANUP, PREVIEW_CLEANUP } from "../src/framework/geometry/implicit/cleanup.js";
import { sharpenMesh } from "../src/framework/geometry/implicit/sharpen.js";
import { applySurfaceDetail, flattenDetail } from "../src/framework/geometry/implicit/detail.js";
import { core, loadFullCore, setCoreEnabled } from "../src/framework/core/core.js";

import { loadMeshFieldBuilder } from "../src/framework/geometry/implicit/mesh-field-loader.js";

await loadFullCore(); // the implicit engine is the core's full build, loaded on demand
await loadMeshFieldBuilder(); // the solid cases' mesh fields (compileImplicit's buildMeshField), loaded on demand
import { NativeSession } from "../src/framework/core/implicit-core.js";
import { bootManifoldKernel } from "../src/testing/manifold.js";
import { handSpec, vaseSpec } from "../test/fixtures/implicit-trees.js";

const arg = process.argv.indexOf("--core");
const coreMode = arg >= 0 ? process.argv[arg + 1] : "both";
if (!["on", "off", "both"].includes(coreMode)) { console.error("usage: bench-implicit.mjs [--core on|off|both]"); process.exit(2); }
// `--only a,b` runs only the named cases (below).
const only = process.argv.indexOf("--only"), names = only >= 0 ? process.argv[only + 1] : null;
if (only >= 0 && (!names || names.startsWith("--"))) { console.error("usage: bench-implicit.mjs [--only name,name]: name at least one case"); process.exit(2); }

// A true cold run: a fresh process that boots the kernel and times its first k.implicit.
const root = fileURLToPath(new URL("..", import.meta.url));
const cold = execFileSync(process.execPath, ["--input-type=module", "-e", `
  const { bootManifoldKernel } = await import(${JSON.stringify(root + "src/testing/manifold.js")});
  const { handSpec } = await import(${JSON.stringify(root + "test/fixtures/implicit-trees.js")});
  const k = await bootManifoldKernel();
  const t = process.cpuUsage(); k.implicit({ ...handSpec(), preview: 1.5 });
  const u = process.cpuUsage(t); console.log(((u.user + u.system) / 1000).toFixed(0));
`], { encoding: "utf8" }).trim();
console.log(`k.implicit(hand) end to end, cold (fresh process): ${cold} CPU ms`);

// CPU time, not wall clock: steadier on a loaded machine (every stage is single-threaded).
const cpuMs = (u) => (u.user + u.system) / 1000;
const time = (f) => { const t = process.cpuUsage(); const r = f(); return [r, cpuMs(process.cpuUsage(t))]; };
const { spec: vase, images } = vaseSpec();
// The hand at 0.5 mm is the spec's print-tier target (docs/research/organic-shapes.md §9).
// Each case cleans up as its tier does: the preview grids decimate (PREVIEW_CLEANUP).
// The solid leaves (the MESH op, test/core-parity.test.js's fixtures): the plate and boss join
// (a blended union of two solids) at both tiers and the blob shrink (offset −2), at 0.6 mm.
// Their solids come from a preview kernel, as a forge's would; compile includes buildMeshField.
const sk = await bootManifoldKernel();
const solidLeaf = (solid) => ({ kind: "solid", solid });
const solidJoin = { root: { kind: "union", k: 8, children: [
  solidLeaf(sk.box({ min: [-30, -20, 0], max: [30, 20, 6] })), solidLeaf(sk.cylinder({ r: 8, h: 26 }).at([0, 0, 4])),
] } };
const solidShrink = { root: { kind: "offset", d: -2, child: solidLeaf(sk.sphere(16)
  .union(sk.box({ min: [-8, -8, -22], max: [8, 8, 0] })).union(sk.cylinder({ r: 6, h: 44 }).rotateY(90).at([-22, 0, 4]))) } };
// The sharpen stage's cases (test/implicit-sharpen.test.js): the boss near a plate's edge, the boss
// in an L bracket's inside corner, the knurl at both tiers, and two blended spheres (no sharp edge).
const solidPlate = { root: { kind: "union", k: 8, children: [
  solidLeaf(sk.box({ min: [-30, -20, 0], max: [30, 20, 6] })), solidLeaf(sk.cylinder({ r: 8, h: 26 }).at([20, 0, 4])),
] } };
const solidBracket = { root: { kind: "union", k: 6, children: [
  solidLeaf(sk.box({ min: [-30, -20, 0], max: [30, 20, 6] }).union(sk.box({ min: [-30, -20, 0], max: [-24, 20, 30] }))),
  solidLeaf(sk.cylinder({ r: 5, h: 20 }).at([-14, 0, 4])),
] } };
const KNURL = "vec2 z = normalize(p.xy); for (int i = 0; i < 4; i++) { z = vec2(z.x * z.x - z.y * z.y, 2.0 * z.x * z.y); } "
  + "float c = cos(p.z * 1.3); float s = sin(p.z * 1.3); return max(z.x * c - z.y * s, z.x * c + z.y * s);";
const knurl = { root: { kind: "displace", amount: 0.7, child: solidLeaf(sk.cylinder({ r: 12, h: 30 })), by: { expr: KNURL } } };
const spheres = { root: { kind: "union", k: 6, children: [{ kind: "sphere", r: 10, at: [-6, 0, 0] }, { kind: "sphere", r: 10, at: [6, 0, 0] }] } };
// A long expression stresses block planning separately from native sampling.
const petals = Array.from({ length: 32 }, (_, i) => {
  const a = i * Math.PI / 16;
  const centre = [24 * Math.cos(a), 24 * Math.sin(a), 5 * Math.sin(3 * a)];
  return `d = smin(d, length(p - vec3(${centre.map(x => x.toFixed(6)).join(", ")})) - 5.0, 1.5);`;
});
const wreath = { root: { kind: "expr", lipschitz: 1, box: [[-34, -34, -14], [34, 34, 14]],
  sdf: `float d = 100.0; ${petals.join("\n")} return d;` } };
const cases = [["wreath", wreath, 0.6, new Map(), PREVIEW_CLEANUP],
  ["hand preview", handSpec(), 1.5, new Map(), PREVIEW_CLEANUP], ["hand print", handSpec(), 0.8, new Map(), CLEANUP],
  ["hand 0.5 mm", handSpec(), 0.5, new Map(), CLEANUP], ["vase preview", vase, 1.2, images, PREVIEW_CLEANUP],
  ["join preview", solidJoin, 0.6, new Map(), PREVIEW_CLEANUP], ["join print", solidJoin, 0.6, new Map(), CLEANUP],
  ["shrink preview", solidShrink, 0.6, new Map(), PREVIEW_CLEANUP],
  ["plate-edge", solidPlate, 0.6, new Map(), PREVIEW_CLEANUP], ["bracket-corner", solidBracket, 0.6, new Map(), PREVIEW_CLEANUP],
  ["knurl preview", knurl, 0.6, new Map(), PREVIEW_CLEANUP], ["knurl print 0.3", knurl, 0.3, new Map(), CLEANUP],
  ["spheres", spheres, 0.6, new Map(), PREVIEW_CLEANUP]];
const picked = only >= 0 ? cases.filter(([name]) => names.split(",").includes(name)) : cases;

for (const on of coreMode === "both" ? [false, true] : [coreMode === "on"]) {
  console.log(`\ncore ${on ? "on" : "off"}`);
  setCoreEnabled(on);
  if (on && !core()) { console.log("core unavailable"); continue; }
  // Every case then runs meshImplicit's sequence: cleanup, the sharpen stage (`sharpen`, its own
  // column, timed alone on both paths), and detail. A contact root (the hand) runs the owner
  // path: the owner mesher, and `seam` (the crease cut before sharpen, untangle after it).
  // Other cases have no seam stage.
  console.log("case            compile    plan  sample  mesh  cleanup  seam  sharpen  detail  total   tris     samples  programs");
  for (const [name, spec, edge, imgs, cleanupOpts] of picked) {
    for (let warm = 0; warm < 2; warm++) {
      const [c, tc] = time(() => compileImplicit(spec, { images: imgs }));
      // plan = block selection and program emission, sample = evaluation; with the core on, every later stage runs on one
      // native session (meshImplicitCore's sequence; only the final mesh is read back).
      let st, sess = null;
      const [plan, tp] = time(() => planLeaves(c, edge));
      const owner = c.ownerRoot >= 0 ? c.ir.nodes[c.ownerRoot] : null;
      try {
        let ts, tm, tcl, tse = 0, tsh, td = 0, d;
        if (on) {
          sess = new NativeSession(core());
          [, ts] = time(() => {
            plan.textures.forEach((t) => sess.addTexture(t)); (plan.textures.meshes ?? []).forEach((f) => sess.addMesh(f));
            plan.programs.forEach((p) => sess.addProgram(p));
            if (owner) sess.setContact(owner);
            sess.sample(plan, { readBack: false });
          });
          [, tm] = time(() => (owner ? sess.meshOwners({ readBack: false }) : sess.mesh({ readBack: false })));
          [, tcl] = time(() => sess.cleanup(cleanupOpts, { readBack: false }));
          let tcr = 0, tun = 0;
          if (owner) [, tcr] = time(() => sess.crease({ readBack: false }));
          [d, tsh] = time(() => sess.sharpen({ readBack: !owner && !c.detail.length }));
          if (owner) [d, tun] = time(() => sess.untangle({ readBack: !c.detail.length }));
          tse = tcr + tun;
          if (c.detail.length) [d, td] = time(() => sess.detail(flattenDetail(c)));
        } else {
          let s, m;
          [s, ts] = time(() => evaluateLeaves(plan));
          [m, tm] = time(() => (owner ? meshStoreOwners(s, { gap: owner.gap }) : meshStore(s)));
          [d, tcl] = time(() => cleanupMesh(s, m, cleanupOpts));
          let tcr = 0, tun = 0;
          if (owner) [d, tcr] = time(() => cutCreases(s, d, owner.attWorld));
          [d, tsh] = time(() => sharpenMesh(s, d));
          if (owner) [d, tun] = time(() => untangle(s, d));
          tse = tcr + tun;
          if (c.detail.length) [d, td] = time(() => applySurfaceDetail(s, d, c));
        }
        st = [ts, tm, tcl, tse, tsh, td, d];
      } finally { sess?.destroy(); }
      if (warm === 0) continue;
      const [ts, tm, tcl, tse, tsh, td, d] = st;
      const total = tc + tp + ts + tm + tcl + tse + tsh + td;
      console.log(`${name.padEnd(15)} ${tc.toFixed(0).padStart(7)} ${tp.toFixed(0).padStart(7)} ${ts.toFixed(0).padStart(7)} ${tm.toFixed(0).padStart(5)} ${tcl.toFixed(0).padStart(8)} ${tse.toFixed(0).padStart(5)} ${tsh.toFixed(0).padStart(8)} ${td.toFixed(0).padStart(7)} ${total.toFixed(0).padStart(6)} ${String(d.indices.length / 3).padStart(8)} ${String(plan.samples).padStart(9)} ${String(plan.programs.length).padStart(9)}`);
    }
  }
  // A fresh kernel per mode: the solid cache would otherwise answer the second mode.
  const k = await bootManifoldKernel();
  k.implicit({ ...handSpec(), preview: 1.4 });   // warm-up (a different grid: no cache hit below)
  const [, tk] = time(() => k.implicit({ ...handSpec(), preview: 1.5 }));
  console.log(`k.implicit(hand) end to end, after warm-up: ${tk.toFixed(0)} CPU ms`);
}
setCoreEnabled(true);

// The shrink body both ways, on one preview kernel with the core on: the solid's triangle
// count, k.implicit's offset −2 end to end at a 0.6 mm grid (a fresh kernel, so no cache),
// and Solid.offset(−2) (Manifold's Minkowski difference) on the same solid.
{
  const body = solidShrink.root.child.solid;
  const m = body.toMesh(), tris = m.indices ? m.indices.length / 3 : m.positions.length / 9;
  const k = await bootManifoldKernel({ meshFields: true });
  const [, tf] = time(() => k.implicit({ ...solidShrink, preview: 0.6 }));
  const [, to] = time(() => body.offset(-2));
  console.log(`\nshrink body (${tris} triangles), preview kernel, core on:`);
  console.log(`  k.implicit offset -2 at 0.6 mm, end to end: ${tf.toFixed(0)} CPU ms`);
  console.log(`  Solid.offset(-2): ${to.toFixed(0)} CPU ms`);
}
