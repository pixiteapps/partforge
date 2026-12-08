// One benchmark case in a fresh process: `node spike/occt8/case.mjs <case>`.
// Prints exactly one JSON line on stdout: { case, ok, ms, heapBefore, heapAfter, ... }.
// A fresh process per run gives each case a clean WASM heap (heap growth is
// monotonic, so heapAfter is the peak), and lets the runner kill a hung case —
// a WASM boolean cannot be interrupted from inside its own thread.
import { performance } from "node:perf_hooks";
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const caseName = process.argv[2];

// Works for both replicad-opencascadejs layouts: 0.23 (src/) and 1.x (dist/).
function ocPaths() {
  const pkgDir = path.join(ROOT, "node_modules", "replicad-opencascadejs");
  for (const dir of ["src", "dist"]) {
    const js = path.join(pkgDir, dir, "replicad_single.js");
    const wasm = path.join(pkgDir, dir, "replicad_single.wasm");
    if (fs.existsSync(js) && fs.existsSync(wasm)) return { js, wasm };
  }
  throw new Error("no replicad_single build found");
}

// Peak WASM memory: whichever view of the memory the glue exposes.
let OCREF = null;
function heapBytes() {
  const oc = OCREF;
  if (!oc) return null;
  for (const k of ["HEAP8", "HEAPU8"]) if (oc[k]?.buffer) return oc[k].buffer.byteLength;
  if (oc.wasmMemory?.buffer) return oc.wasmMemory.buffer.byteLength;
  if (typeof oc.getHeapSize === "function") return oc.getHeapSize();
  return null;
}

const pkgVersion = (name) => JSON.parse(fs.readFileSync(path.join(ROOT, "node_modules", name, "package.json"), "utf8")).version;
const versions = () => ({ replicad: pkgVersion("replicad"), oc: pkgVersion("replicad-opencascadejs") });

async function boot() {
  const { bootOcctKernel } = await import(path.join(ROOT, "src/testing/occt.js"));
  const k = await bootOcctKernel();
  const replicad = await import("replicad");
  OCREF = replicad.getOC();
  return { k, replicad };
}

const t = () => performance.now();
async function timed(fn) { const s = t(); const v = await fn(); return [t() - s, v]; }

// ---- shared geometry -------------------------------------------------------
const PITCH = 1.5, MAJOR_R = 5;
const Hh = (Math.sqrt(3) / 2) * PITCH;
const ROOT_R = MAJOR_R - (5 / 8) * Hh;
const CREST_FLAT = PITCH / 8, ROOT_FLAT = PITCH / 4;
const RISE = (PITCH - CREST_FLAT - ROOT_FLAT) / 2;
const thread = (k, rootR, turns) => k.screwSweep({
  profile: [[rootR, 0], [rootR, ROOT_FLAT], [MAJOR_R, ROOT_FLAT + RISE],
    [MAJOR_R, ROOT_FLAT + RISE + CREST_FLAT], [rootR, PITCH]],
  pitch: PITCH, turns,
});
const bore = (k, turns) => k.cylinder({ r: ROOT_R, h: PITCH * turns + 2 }).translate([0, 0, -1]);
const stock = (k, turns) => k.cylinder({ r: MAJOR_R + 3, h: PITCH * turns + 4 }).translate([0, 0, -2]);
const ngon = (n, r) => Array.from({ length: n }, (_, i) => [r * Math.cos((2 * Math.PI * i) / n), r * Math.sin((2 * Math.PI * i) / n)]);
const prism = (k, n) => k.extrude(ngon(n, 20), 10);

async function buildPart(k, file) {
  const { buildView } = await import(path.join(ROOT, "src/framework/oracle/build.js"));
  const part = (await import(path.join(ROOT, "src/parts", file))).default;
  const view = Array.isArray(part.views) ? part.views[0] : Object.keys(part.views ?? { default: 0 })[0];
  const out = buildView(k, part, view);
  return { view, subparts: out.length, triangles: out.reduce((a, o) => a + (o.mesh?.triangles ?? 0), 0),
    volume: out.reduce((a, o) => a + (o.solid.volume?.() ?? 0), 0) };
}

const CASES = {
  // (a) cold start: wasm compile + instantiate, then kernel + first primitive.
  async cold() {
    const p = ocPaths();
    const s0 = t();
    const bytes = fs.readFileSync(p.wasm);
    const sRead = t();
    const mod = await WebAssembly.compile(bytes);
    const sCompile = t();
    globalThis.require = globalThis.require ?? require;
    globalThis.__dirname = globalThis.__dirname ?? path.dirname(p.js);
    const { default: init } = await import(p.js);
    const OC = await init({ wasmBinary: bytes });
    OCREF = OC;
    const sInit = t();
    const replicad = await import("replicad");
    replicad.setOC(OC);
    const { createOcctKernel } = await import(path.join(ROOT, "src/framework/geometry/occt-backend.js"));
    const k = createOcctKernel(replicad);
    const sKernel = t();
    const box = k.box({ min: [0, 0, 0], max: [10, 10, 10] });
    const vol = box.volume();
    const mesh = box.toMesh();
    const sFirst = t();
    void mod;
    return { readMs: sRead - s0, compileOnlyMs: sCompile - sRead, initMs: sInit - sCompile,
      kernelMs: sKernel - sInit, firstPrimitiveMs: sFirst - sKernel, totalMs: sFirst - s0,
      volume: vol, triangles: mesh.triangles, wasmBytes: bytes.length };
  },

  // (b) booleans
  async plateHoles({ k }) { // 10x10 grid of holes cut from a plate, one cutAll
    const plate = k.box({ min: [0, 0, 0], max: [110, 110, 5] });
    const holes = [];
    for (let i = 0; i < 10; i++) for (let j = 0; j < 10; j++)
      holes.push(k.cylinder({ r: 3, h: 7 }).translate([10 + i * 10, 10 + j * 10, -1]));
    const out = plate.cutAll(holes);
    return { volume: out.volume(), expected: 110 * 110 * 5 - 100 * Math.PI * 9 * 5 };
  },
  async unionChain({ k }) { // sequential unions of 40 overlapping spheres/cylinders
    let acc = k.cylinder({ r: 4, h: 40 });
    for (let i = 0; i < 40; i++) acc = acc.union(k.sphere(3).translate([3 * Math.cos(i), 3 * Math.sin(i), i]));
    return { volume: acc.volume() };
  },
  async threadClearance({ k }) { // bore + thread with the documented 0.05 clearance
    const out = stock(k, 6).cutAll([bore(k, 6), thread(k, ROOT_R + 0.05, 6)]);
    return { volume: out.volume() };
  },
  async tappedBore({ k }) { // the op made for the pathological case (~14 s on 7.6 per docs)
    const tool = k.tappedBore({ d: ROOT_R * 2, pitch: PITCH, turns: 6 });
    const out = stock(k, 6).cut(tool);
    return { volume: out.volume() };
  },
  // The pathological case, guard bypassed: bore and thread root on the same
  // cylinder, fused then cut exactly as the backend's cutAll would (freeform
  // operand → edge-merged boolean). Documented: >15 min on 7.6, 6 turns.
  async coincidentRaw({ k, replicad }) {
    const { edgeMergedBoolean } = await import(path.join(ROOT, "src/framework/geometry/occt-boolean.js"));
    const sh = (s) => s._mat()._s;
    const tools = edgeMergedBoolean(replicad, "fuse", sh(bore(k, 6)), sh(thread(k, ROOT_R, 6)));
    const out = edgeMergedBoolean(replicad, "cut", sh(stock(k, 6)), tools);
    return { volume: replicad.measureVolume(out) };
  },
  // The same pair through replicad's own fuse/cut (SimplifyResult with face
  // merge) — the path the documented 15-minute hang was measured on, before the
  // backend moved freeform operands to the edge-merged boolean.
  async coincidentReplicad({ k, replicad }) {
    const sh = (s) => s._mat()._s.clone();
    const tools = sh(bore(k, 6)).fuse(sh(thread(k, ROOT_R, 6)));
    const out = sh(stock(k, 6)).cut(tools);
    return { volume: replicad.measureVolume(out) };
  },
  async partScrew({ k }) { return buildPart(k, "screw.js"); },
  async partPlanter({ k }) { return buildPart(k, "planter.js"); },
  async partGasket({ k }) { return buildPart(k, "gasket.js"); },
  async partFilletedBox({ k }) { return buildPart(k, "filleted-box.js"); },

  // (c) fillet / chamfer: n-gon prisms, all edges (3n edges)
  ...Object.fromEntries([4, 16, 66].flatMap((n) => [
    [`fillet${3 * n}`, async ({ k }) => { const s = prism(k, n); const out = s.fillet(0.3); const v = out.volume(); return { edges: 3 * n, volume: v, base: s.volume(), warnings: k.takeBuildWarnings?.() ?? [] }; }],
    [`chamfer${3 * n}`, async ({ k }) => { const s = prism(k, n); const out = s.chamfer(0.3); const v = out.volume(); return { edges: 3 * n, volume: v, base: s.volume(), warnings: k.takeBuildWarnings?.() ?? [] }; }],
  ])),

  // (d) shell / offset
  async shellBox({ k }) {
    const out = k.box({ min: [0, 0, 0], max: [40, 30, 20] }).shell({ t: 2, open: { inPlane: "XY", at: 20 } });
    return { volume: out.volume(), expected: 40 * 30 * 20 - 36 * 26 * 18, warnings: k.takeBuildWarnings?.() ?? [] };
  },
  async shellFilleted({ k }) {
    const out = k.box({ min: [0, 0, 0], max: [40, 30, 20] }).fillet(4).shell({ t: 1.5, open: { inPlane: "XY", at: 20 } });
    return { volume: out.volume(), warnings: k.takeBuildWarnings?.() ?? [] };
  },
  async offsetGrow({ k }) { const out = k.box({ min: [0, 0, 0], max: [30, 20, 10] }).offset(2); return { volume: out.volume() }; },
  async offsetShrinkSphere({ k }) { const b = k.sphere(20); const out = b.cut(b.offset(-2)); return { volume: out.volume(), expected: (4 / 3) * Math.PI * (8000 - 5832) }; },
  async offsetFails({ k }) { // documented to fail: shrink past half the thinnest wall
    try { k.box({ min: [0, 0, 0], max: [30, 20, 10] }).offset(-6).volume(); return { threw: false }; }
    catch (e) { return { threw: true, message: String(e.message).slice(0, 120) }; }
  },
  async roundAllBox({ k }) { const out = k.box({ min: [0, 0, 0], max: [30, 20, 10] }).roundAll(2); return { volume: out.volume(), warnings: k.takeBuildWarnings?.() ?? [] }; },

  // (e) toMesh on a moderately complex part (threaded body + hex head, print quality)
  async meshThreaded({ k }) {
    const body = stock(k, 6).cutAll([bore(k, 6), thread(k, ROOT_R + 0.05, 6)]);
    body.volume(); // build first, mesh timed separately below
    const s = t();
    const m = body.toMesh({ quality: "print" });
    return { meshMs: t() - s, triangles: m.triangles, edges: m.edges.length };
  },
  async meshFilleted({ k }) {
    const body = prism(k, 16).fillet(1).cut(k.cylinder({ r: 8, h: 12 }).translate([0, 0, -1]));
    body.volume();
    const s = t();
    const m = body.toMesh({ quality: "print" });
    return { meshMs: t() - s, triangles: m.triangles, edges: m.edges.length };
  },

  // (f) STEP export + import round trip
  async stepRoundTrip({ k, replicad }) {
    const a = prism(k, 16).fillet(1).cut(k.cylinder({ r: 8, h: 12 }).translate([0, 0, -1]));
    const b = stock(k, 6).cutAll([bore(k, 6), thread(k, ROOT_R + 0.05, 6)]).translate([50, 0, 0]);
    const va = a.volume(), vb = b.volume();
    const s0 = t();
    const buf = await k.toSTEP([{ name: "plate", solid: a, color: 0x3366cc }, { name: "nut", solid: b }]);
    const exportMs = t() - s0;
    const text = new TextDecoder().decode(buf);
    fs.writeFileSync(path.join(ROOT, "spike/occt8/results", `roundtrip-oc${versions().oc}.step`), new Uint8Array(buf));
    const s1 = t();
    const imported = await replicad.importSTEP(new Blob([buf]));
    const importMs = t() - s1;
    const vi = replicad.measureVolume(imported);
    return { exportMs, importMs, bytes: buf.byteLength, schema: (text.match(/FILE_SCHEMA\s*\(\s*\(\s*'([^']*)'/) || [])[1],
      entities: (text.match(/^#\d+/gm) || []).length, volumeIn: va + vb, volumeOut: vi };
  },

  // memory: 500 booleans, heap sampled every 50. Raw replicad (explicit delete)
  // and through the kernel (distinct params so the cache never hits; dropCache
  // between samples so retention is not counted as a leak).
  async leakRaw({ replicad }) {
    const { makeBox, makeCylinder } = replicad;
    const samples = [];
    const N = Number(process.env.LEAK_N ?? 500), step = N / 10;
    for (let i = 0; i <= N; i++) {
      if (i % step === 0) { globalThis.gc?.(); samples.push([i, heapBytes()]); }
      if (i === N) break;
      const box = makeBox([0, 0, 0], [20, 20, 10]);
      const cyl = makeCylinder(3 + (i % 7) * 0.1, 12, [10, 10, -1]);
      const out = box.cut(cyl);
      out.delete();
    }
    return { samples };
  },
  async leakKernel({ k }) {
    const samples = [];
    for (let i = 0; i <= 500; i++) {
      if (i % 50 === 0) { k.dropCache?.(); globalThis.gc?.(); samples.push([i, heapBytes()]); }
      if (i === 500) break;
      const out = k.box({ min: [0, 0, 0], max: [20, 20, 10 + i * 1e-3] }).cut(k.cylinder({ r: 3, h: 12 }).translate([10, 10, -1]));
      out.volume();
    }
    return { samples };
  },
  async leakThread({ k }) { // the heavier boolean class: freeform operand, edge-merged path
    const samples = [];
    const N = Number(process.env.LEAK_N ?? 100), step = N / 10;
    for (let i = 0; i <= N; i++) {
      if (i % step === 0) { k.dropCache?.(); globalThis.gc?.(); samples.push([i, heapBytes()]); }
      if (i === N) break;
      const out = k.cylinder({ r: 9, h: 6 + i * 1e-3 }).cut(thread(k, ROOT_R + 0.05, 2));
      out.volume();
    }
    return { samples };
  },
};

async function main() {
  const fn = CASES[caseName];
  if (!fn) { console.log(JSON.stringify({ case: caseName, ok: false, error: `unknown case; known: ${Object.keys(CASES).join(",")}` })); process.exit(2); }
  const result = { case: caseName, versions: versions() };
  try {
    if (caseName === "cold") {
      const [ms, v] = await timed(() => fn());
      Object.assign(result, { ok: true, ms, heapAfter: heapBytes(), ...v });
    } else {
      const ctx = await boot();
      const heapBefore = heapBytes();
      const [ms, v] = await timed(() => fn(ctx));
      Object.assign(result, { ok: true, ms, heapBefore, heapAfter: heapBytes(), ...v });
    }
  } catch (e) {
    Object.assign(result, { ok: false, heapAfter: heapBytes(), error: String(e?.message ?? e).slice(0, 400), code: e?.code });
  }
  result.rss = process.memoryUsage().rss;
  console.log("@@RESULT " + JSON.stringify(result));
  process.exit(0);
}
main();
