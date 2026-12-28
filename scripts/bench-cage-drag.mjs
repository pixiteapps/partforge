// scripts/bench-cage-drag.mjs — where one rebuild of a subdivision-cage body spends its time.
// Usage: node scripts/bench-cage-drag.mjs   (Node 24)
// Times are CPU milliseconds, the median of 12 runs at the preview tier. Each run moves a
// parameter a little (a curl, a tail lift), so no cache answers a build. Rows:
//   cage code     the part's cage code, plus cage.snapshot()
//   levelFor      the level search (builds the levels up to the one it picks)
//   subdivide     the smoothing, reusing the search's mesh
//   selfIntersect the self-intersection check on the smoothed mesh
//   manifold      manifoldFromWeldedMesh, the Manifold import
//   cut           the part's boolean cut on the imported body
//   toMesh        toMesh({ quality: "preview" }) on the cut body
//   toMesh+ties   the same toMesh with ties (subdiv/ties.js), as a canonical generate asks;
//                 "ties" below is its median minus toMesh's: the cost of the ties alone
//   whole build   k.subdiv + cut + toMesh from the part's own build function
// Then, for the cage hand only, the viewer's side of a drag (skin/cage-deform.js), the
// median of 20 moves of one curl from one delivered base:
//   deformCage    one re-pose of the delivered mesh from the moved cage's points
//   skin deform() one full skin controller deform() after the first: the live build probe
//                 at the new params, the drag validity check, then deformCage, then the
//                 viewer write (a no-op stub here)
//   first deform  the first deform() of a drag on a freshly recorded base, which also makes
//                 the drag state (median of 8 fresh controllers); its parts, alone:
//     plan          makeCageBase: the subdiv plan from the base's snapshot
//     check         tiesAgree: every delivered vertex placed from its tie on the plan's rest
//                   surface against where it was delivered
//     copies        the copies of positions and normals, and the scratch pair
// and the bytes the controller holds for the hand beyond the delivery itself: idle (a
// recorded base: references only) and during a drag (the plan's typed arrays, the limit
// normals, the copies and the scratch).
//   dragValidity L1, L2   the drag validity check (subdiv/index.js) alone, at levels 1 and
//                 2 of the base's plan; DRAG_CHECK_LEVEL is the level the drag uses
// and the first curl, stepping every finger's curl up from 0° through its range in 0.5°
// steps with every knuckle at 90° and the thumb at 60°, that the full check (the body's own
// level, as meshSubdiv builds it) and the drag check each refuse.
// Last, a LARGE body of three mesh cages (docs/superpowers/specs/2026-12-27-multi-cage-drag-
// design.md): a 1,944-quad ball and two 1,734-quad ones buried in its side, unioned and cut
// flat, with one slider that scales the ball's points. Written as a forge with a data file
// is: the points and faces come from k.data and the build ends in a label. Each drag goes
// through what mount.js runs for one slider input: the pose fast path's repair(), which looks
// for a pose-only change first, then the skin controller's deform(), both on the one probe
// they share (probe-data.js). The delivery comes first and the part's data after it, so a body that stops following a drag for its data or its
// label fails here ("a move was not drawn"). "builds per
// move" counts the runs of the part's build in those dry runs. A move is split by the two
// functions the controller takes:
//   probe         the live build probe, which reads its own copy of the data
//   validity      the drag validity check, on all three cages (its clock is the controller's
//                 own injected `now`)
//   deform        the rest: the three smooth surfaces and every vertex placed
//   total         repair() and deform() together, against the design's goal of 40 ms (PASS or FAIL)
// These rows are main-thread CPU ms, what the goal is stated in, with every move checked; the
// wall-clock total is beside them. "budget rule" is a second drag that rations the check as a
// slider drag does (skin-drag.js's VALIDITY_BUDGET_MS and MAX_VALIDITY_SKIP): the mean over
// whole cycles of one checked move and the unchecked ones after it. "exact build" is what each move cost before:
// the part's build and its toMesh with ties at a new value.
import { bootManifoldKernel } from "../src/testing/manifold.js";
import { resolveParams } from "../src/framework/part-model.js";
import { levelFor, subdivide, SUBDIV_TOLERANCE, SUBDIV_MAX_TRIANGLES } from "../src/framework/geometry/subdiv/surface.js";
import { selfIntersections } from "../src/framework/geometry/subdiv/self-intersect.js";
import { manifoldFromWeldedMesh } from "../src/framework/geometry/mesh-build.js";
import hand, { cageHand } from "../src/parts/cage-hand.js";
import whale, { whaleCage } from "../src/parts/organic-whale.js";
import { probePoses } from "../src/framework/pose-probe.js";
import { createProbeData } from "../src/framework/probe-data.js";
import { createPoseFastPath } from "../src/framework/pose-fast-path.js";
import { createSkinDrag, VALIDITY_BUDGET_MS } from "../src/framework/skin/skin-drag.js";
import { makeCageBase, tiesAgree, deformCage } from "../src/framework/skin/cage-deform.js";
import { dragValidity, DRAG_CHECK_LEVEL } from "../src/framework/geometry/subdiv/index.js";
import { createCage } from "../src/framework/geometry/subdiv/cage.js";
import { quadSphere } from "../test/helpers/quad-sphere.js";
import { writeSafetensors } from "../test/helpers/safetensors.js";

const RUNS = 12;
const PREVIEW = { quality: "preview" };
const cpuMs = (u) => (u.user + u.system) / 1000;
const time = (f) => { const t = process.cpuUsage(); const r = f(); return [r, cpuMs(process.cpuUsage(t))]; };
// This thread alone: no garbage-collector or compiler helper threads.
const threadMs = () => cpuMs(process.threadCpuUsage());
const median = (a) => [...a].sort((x, y) => x - y)[a.length >> 1];
const f1 = (x) => x.toFixed(1);

// Each case: how to make the cage at step i, and the part's own build (for the whole row).
const CASES = [
  {
    name: "cage-hand",
    params: (i) => ({ ...hand.defaults, indexCurl: 20 + 0.3 * i, middleCurl: 20 + 0.2 * i }),
    cage: (k, p) => cageHand(k.cage, resolveParams(hand, p).d),
    whole: (k, p) => hand.parts.hand.build(k, p, resolveParams(hand, p).d),
    part: hand.parts.hand,
  },
  {
    name: "organic-whale",
    params: (i) => ({ ...whale.defaults, tailLift: 6 + 0.3 * i }),
    cage: (k, p) => whaleCage(k, p),
    whole: (k, p) => whale.parts.whale.build(k, p),
    part: whale.parts.whale,
  },
];

const wasm = await (await import("manifold-3d")).default().then((m) => { m.setup(); return m; });
const kernel = await bootManifoldKernel();
const bracket = (name, f, k = kernel) => { k.beginSubPart(name); try { return f(); } finally { k.endSubPart(); k.cleanup?.(); } };

// The cut after k.subdiv, applied as the part does: a flat under the body.
function cutOf(k, body) {
  const { min, max } = body.boundingBox();
  const flat = 1.5;
  return body.cut(k.box({ min: [min[0] - 1, min[1] - 1, min[2] - 1], max: [max[0] + 1, max[1] + 1, min[2] + flat] }));
}

const tolerance = SUBDIV_TOLERANCE.preview, maxTriangles = SUBDIV_MAX_TRIANGLES.preview;
const results = [];
for (const c of CASES) {
  const rows = { "cage code": [], levelFor: [], subdivide: [], selfIntersect: [], manifold: [], cut: [], toMesh: [], "toMesh+ties": [], "whole build": [] };
  let info = {};
  // Run 0 warms the engine and is dropped; runs 1..RUNS are timed.
  for (let i = 0; i <= RUNS; i++) {
    const p = c.params(i);
    const keep = i > 0;
    const push = (row, ms) => { if (keep) rows[row].push(ms); };
    // Stages on a fresh cage.
    bracket(c.name, () => {
      const [snapshot, tCage] = time(() => c.cage(kernel, p).snapshot());
      push("cage code", tCage);
      const [lf, tLevel] = time(() => levelFor(snapshot, tolerance, { maxTriangles }));
      push("levelFor", tLevel);
      const [mesh, tSub] = time(() => subdivide(snapshot, lf.level, lf.mesh));
      push("subdivide", tSub);
      push("selfIntersect", time(() => selfIntersections(mesh))[1]);
      const [m, tMan] = time(() => manifoldFromWeldedMesh(wasm, mesh.positions, mesh.indices, wasm.Manifold.reserveIDs(1)));
      push("manifold", tMan);
      m.delete?.();
      info = { level: lf.level, faces: snapshot.faces.length, triangles: mesh.indices.length / 3, met: lf.met };
    });
    // The cut and toMesh, on a body k.subdiv has already built (that cost is the rows above).
    bracket(c.name, () => {
      const q = c.params(i + 100);
      const body = kernel.subdiv(c.cage(kernel, q));
      const [cutBody, tCut] = time(() => cutOf(kernel, body));
      push("cut", tCut);
      push("toMesh", time(() => cutBody.toMesh(PREVIEW))[1]);
      const [withTies, tTies] = time(() => cutBody.toMesh({ ...PREVIEW, ties: true }));
      if (!withTies.ties) throw new Error(`${c.name}: the cut body carries no ties`);
      push("toMesh+ties", tTies);
    });
    // The whole thing, as the worker builds it.
    bracket(c.name, () => {
      const q = c.params(i + 200);
      push("whole build", time(() => c.whole(kernel, q).toMesh(PREVIEW))[1]);
    });
  }
  results.push({ c, info, rows });
}

console.log(`\nCPU ms, median of ${RUNS}, preview tier, Node ${process.version}`);
for (const { c, info, rows } of results) {
  console.log(`\n${c.name}: level ${info.level}${info.met ? "" : " (tolerance unmet)"}, ${info.faces} cage faces, ${info.triangles} triangles`);
  for (const [row, v] of Object.entries(rows)) console.log(`  ${row.padEnd(14)} ${f1(median(v)).padStart(8)}`);
  const d = (r) => median(rows[r]);
  console.log(`  ${"ties".padEnd(14)} ${f1(d("toMesh+ties") - d("toMesh")).padStart(8)}   (toMesh+ties − toMesh)`);
  console.log(`  ${"drag sum".padEnd(14)} ${f1(d("cage code") + d("manifold") + d("cut") + d("toMesh")).padStart(8)}   (cage code + manifold + cut + toMesh)`);
}

// The viewer's side of a cage drag on the hand: one delivered base, 20 moves of a curl.
{
  const DRAG_RUNS = 20;
  const at = { ...hand.defaults };
  const delivered = bracket("hand", () => {
    const m = hand.parts.hand.build(kernel, at, resolveParams(hand, at).d).toMesh({ ...PREVIEW, ties: true });
    return { frame: "canonical", positions: m.positions, normals: m.normals, ties: m.ties };
  });
  if (!delivered.ties) throw new Error("cage-hand: the delivered mesh carries no ties");
  const probeAt = (p) => probePoses(hand, "assembly", p, { scope: "build" }).get("hand");
  const base = makeCageBase(probeAt(at).cages, delivered.ties, delivered.positions);
  const { plan } = base.cages[0];
  const n = delivered.positions.length;
  const P = new Float32Array(n), N = new Float32Array(n);
  const deformMs = [], checkMs = { 1: [], 2: [] };
  for (let i = 0; i <= DRAG_RUNS; i++) {
    const live = probeAt({ ...at, indexCurl: 30 + i }).cages;
    const [ok, ms] = time(() => deformCage(base, live, P, N));
    if (!ok) throw new Error("deformCage refused the hand's own cage");
    if (i > 0) deformMs.push(ms);
    for (const level of [1, 2]) {
      const [bad, cms] = time(() => dragValidity(plan, live[0].points, { level }));
      if (bad) throw new Error(`the drag check refused a pose in the hand's range: ${bad.message}`);
      if (i > 0) checkMs[level].push(cms);
    }
  }
  const params = { ...at };
  let version = 0;
  const viewer = { hasSubMesh: () => true, setSubVertices: () => true };
  const skin = createSkinDrag(hand, viewer, { params, getView: () => "assembly", getParamsVersion: () => version });
  skin.recordDelivered("hand", delivered, { view: "assembly", params: { ...at } });
  const controllerMs = [];
  for (let i = 0; i <= DRAG_RUNS; i++) {
    params.indexCurl = 30 + 0.5 * i; version++;
    const [names, ms] = time(() => skin.deform());
    if (names.length !== 1) throw new Error("the skin controller did not deform the hand");
    if (i > 0) controllerMs.push(ms);
  }
  console.log(`\ncage-hand drag, CPU ms, median of ${DRAG_RUNS}: ${n / 3} delivered vertices, ${plan.indices.length / 3} limit triangles (level ${plan.level})`);
  console.log(`  ${"deformCage".padEnd(14)} ${f1(median(deformMs)).padStart(8)}`);
  console.log(`  ${"skin deform()".padEnd(14)} ${f1(median(controllerMs)).padStart(8)}   (live probe + check + deformCage)`);

  // The first deform of a drag: a fresh controller each time, so each one makes its drag state.
  const firstMs = [], planMs = [], agreeMs = [], copyMs = [];
  for (let i = 0; i <= 8; i++) {
    const q = { ...at };
    const fresh = createSkinDrag(hand, viewer, { params: q, getView: () => "assembly", getParamsVersion: () => (q.indexCurl === at.indexCurl ? 0 : 1) });
    fresh.recordDelivered("hand", delivered, { view: "assembly", params: { ...at } });
    q.indexCurl = 40;
    const [names, ms] = time(() => fresh.deform({ before: at }));
    if (names.length !== 1) throw new Error("the first deform did not deform the hand");
    const [b, pms] = time(() => makeCageBase(probeAt(at).cages, delivered.ties, delivered.positions));
    const [agree, ams] = time(() => tiesAgree(b, delivered.positions));
    if (!agree) throw new Error("the hand's plan and ties disagree");
    const [, cms] = time(() => [delivered.positions.slice(), delivered.normals.slice(), new Float32Array(n), new Float32Array(n)]);
    if (i > 0) { firstMs.push(ms); planMs.push(pms); agreeMs.push(ams); copyMs.push(cms); }
  }
  console.log(`  ${"first deform".padEnd(14)} ${f1(median(firstMs)).padStart(8)}   (the drag state, then a deform)`);
  console.log(`    ${"plan".padEnd(12)} ${f1(median(planMs)).padStart(8)}`);
  console.log(`    ${"check".padEnd(12)} ${f1(median(agreeMs)).padStart(8)}`);
  console.log(`    ${"copies".padEnd(12)} ${f1(median(copyMs)).padStart(8)}`);

  // Bytes held beyond the delivery: every typed array reachable from the plan, once each.
  const seen = new Set();
  const typedBytes = (o) => {
    if (!o || typeof o !== "object" || seen.has(o)) return 0;
    seen.add(o);
    if (ArrayBuffer.isView(o)) return o.byteLength;
    let sum = 0;
    for (const v of Array.isArray(o) ? o : Object.values(o)) sum += typedBytes(v);
    return sum;
  };
  const planBytes = typedBytes(plan) + base.cages[0].limitNormals.byteLength;
  const meshBytes = 4 * 4 * n;   // copies of positions and normals, and the scratch pair (Float32)
  const mb = (x) => (x / 2 ** 20).toFixed(1);
  console.log(`  bytes held: idle 0 MB (references to the delivery); during a drag ${mb(planBytes + meshBytes)} MB (plan ${mb(planBytes)}, copies + scratch ${mb(meshBytes)})`);
  for (const level of [1, 2]) {
    console.log(`  ${`dragValidity L${level}`.padEnd(14)} ${f1(median(checkMs[level])).padStart(8)}${level === DRAG_CHECK_LEVEL ? "   (the drag's level)" : ""}`);
  }

  // What the drag check misses: the first curl each check refuses. From 0°, not from the
  // top of the range: with the thumb this far over, the index finger meets it part way.
  const FINGERS = ["index", "middle", "ring", "pinky"];
  const curled = (c) => cageHand(createCage, resolveParams(hand, {
    ...at, ...Object.fromEntries(FINGERS.flatMap((f) => [[`${f}Knuckle`, 90], [`${f}Curl`, c]])), thumbCurl: 60,
  }).d).snapshot();
  let full = null, coarse = null;
  for (let c = 0; c <= 100 && (full === null || coarse === null); c += 0.5) {
    const s = curled(c);
    if (full === null) {
      const lf = levelFor(s, tolerance, { maxTriangles });
      if (selfIntersections(subdivide(s, lf.level, lf.mesh)).length) full = c;
    }
    if (coarse === null && dragValidity(plan, s.points)) coarse = c;
  }
  console.log(`  first curl refused (knuckles 90°, thumb 60°): full check ${full ?? "none"}°, drag check ${coarse ?? "none"}°`);
}

// The large body: three mesh cages, one slider.
{
  const GOAL_MS = 40, MOVES = 24;
  const ball = quadSphere(18, 60), small = quadSphere(17, 12);
  const at = (y) => ({ points: small.points.map((q) => [q[0] + 56, q[1] + y, q[2]]), faces: small.faces });
  const left = at(-15), right = at(15);
  const array = (dtype, list) => ({ dtype, shape: [list.length, list[0].length], data: list.flat() });
  const file = writeSafetensors(Object.fromEntries(Object.entries({ ball, left, right }).flatMap(([name, m]) =>
    [[`${name}.points`, array("F32", m.points)], [`${name}.faces`, array("U16", m.faces)]])));
  const rows = ({ data, shape: [count, width] }) =>
    Array.from({ length: count }, (_, i) => Array.from(data.subarray(i * width, (i + 1) * width)));
  let builds = 0;
  const part = {
    meta: { title: "Three cages", units: "mm", backend: "manifold" },
    data: { cages: file },
    defaults: { size: 1 },
    parameters: [{ id: "shape", title: "Shape", controls: [
      { key: "size", type: "slider", label: "Size", min: 0.9, max: 1.1, step: 0.001 },
    ] }],
    views: { v: { label: "V" } },
    parts: { body: {
      label: "Body", views: ["v"],
      build: (k, p) => {
        builds++;
        const arrays = k.data("cages");
        const body = (name, scale = 1) => {
          const points = arrays[`${name}.points`];
          for (let i = 0; i < points.data.length; i++) points.data[i] *= scale;
          return k.subdiv(k.cage({ mesh: { points: rows(points), faces: rows(arrays[`${name}.faces`]) } }));
        };
        return k.union([body("ball", p.size), body("left"), body("right")])
          .cut(k.box({ min: [-200, -200, -200], max: [200, 200, -40] })).label("Head");
      },
    } },
  };
  const dataKernel = await bootManifoldKernel({ data: part.data });
  const build = (p) => bracket("body", () => {
    const m = part.parts.body.build(dataKernel, p, {}).toMesh({ ...PREVIEW, ties: true });
    return { frame: "canonical", positions: m.positions, normals: m.normals, ties: m.ties };
  }, dataKernel);
  const delivered = build(part.defaults);
  if (delivered.ties?.cages?.length !== 3) throw new Error("three cages: the delivered mesh is not tied to three cages");

  // One slider drag from the delivery: a row per move. `everyMove` holds a guard out, as a
  // handle drag does, so the controller checks each move whatever the last check cost.
  const viewer = { hasSubMesh: () => true, setSubVertices: () => true, setSubPose: () => {} };
  const drag = async (moves, { everyMove }) => {
    const params = { ...part.defaults };
    let version = 0, probeMs = 0, marks = [];
    let arrived;
    const ready = new Promise((done) => { arrived = done; });
    const probeData = createProbeData(part, { params, getParamsVersion: () => version, onReady: arrived });
    const probe = (...args) => { const t = threadMs(); try { return probeData.probe(...args); } finally { probeMs += threadMs() - t; } };
    const now = () => { marks.push(threadMs()); return marks.at(-1); };
    // The mesh cache as mount has it here: a canonical delivery, stale after every input.
    let current = true;
    const cache = { isCurrent: () => current, frameOf: () => "canonical", readsOf: () => [], record: () => {}, forget: () => {} };
    const fastPath = createPoseFastPath(part, viewer, cache, { params, getView: () => "v", getParamsVersion: () => version, probe });
    const skin = createSkinDrag(part, viewer, { params, getView: () => "v", getParamsVersion: () => version, probe, now });
    fastPath.recordDelivered("body");
    skin.recordDelivered("body", { ...delivered }, { view: "v", params: { ...params } });
    await Promise.race([ready, new Promise((_, no) => setTimeout(() => no(new Error("three cages: the part's data never arrived")), 10_000).unref())]);
    probeData.take();
    fastPath.dataArrived();
    skin.dataArrived();
    const guard = everyMove ? skin.validityGuard(null) : null;
    const out = [];
    for (let i = 1; i <= moves; i++) {
      const before = { ...params };
      params.size = 1 + 0.003 * i; version++; current = false;
      probeMs = 0; marks = []; builds = 0;
      const wall = performance.now(), from = threadMs();
      const posed = fastPath.repair();
      const names = skin.deform({ before });
      const total = threadMs() - from;
      const wallMs = performance.now() - wall;
      if (posed.length || names.length !== 1 || skin.holdsInvalid()) throw new Error("three cages: a move was not drawn");
      const validity = marks.length ? marks[1] - marks[0] : 0;
      out.push({ probe: probeMs, validity, deform: total - probeMs - validity, total, wall: wallMs, checked: marks.length > 0, builds });
    }
    guard?.release();
    return out;
  };
  await drag(MOVES, { everyMove: true });   // warms the engine
  const [first, ...later] = await drag(MOVES + 1, { everyMove: true });
  if (!later.every((m) => m.checked)) throw new Error("three cages: a move went unchecked");
  const mid = (key) => median(later.map((m) => m[key]));
  const exact = [];
  for (let i = 0; i <= 6; i++) {
    const [, ms] = time(() => build({ size: 1 + 0.003 * i + 0.0011 }));
    if (i > 0) exact.push(ms);
  }
  const quads = [ball, left, right].map((m) => m.faces.length.toLocaleString("en-US")).join(" + ");
  console.log(`\nthree-cage drag, main-thread CPU ms, median of ${MOVES} moves, every move checked: ${quads} cage faces, ${(delivered.positions.length / 3).toLocaleString("en-US")} delivered vertices; points from k.data, body labelled`);
  for (const key of ["probe", "validity", "deform", "total"]) console.log(`  ${key.padEnd(14)} ${f1(mid(key)).padStart(8)}`);
  console.log(`  ${"builds per move".padEnd(15)} ${String(Math.max(...later.map((m) => m.builds))).padStart(5)}`);
  console.log(`  ${"slowest total".padEnd(14)} ${f1(Math.max(...later.map((m) => m.total))).padStart(8)}`);
  console.log(`  ${"wall total".padEnd(14)} ${f1(mid("wall")).padStart(8)}`);
  console.log(`  ${"first move".padEnd(14)} ${f1(first.total).padStart(8)}   (also makes the drag state)`);
  console.log(`  ${"exact build".padEnd(14)} ${f1(median(exact)).padStart(8)}   (process CPU ms, median of ${exact.length})`);
  console.log(`  ${mid("total") <= GOAL_MS ? "PASS" : "FAIL"}: a checked move costs ${f1(mid("total"))} ms against the ${GOAL_MS} ms goal`);

  // The same drag under the budget rule, whole cycles only: from the second checked move (the
  // first two moves are always checked, since the rule needs two readings) up to the last
  // checked one, so the first move and a cut-off cycle at the end do not count.
  const rationed = await drag(4 * MOVES, { everyMove: false });
  const checks = rationed.flatMap((m, i) => (m.checked && i > 0 ? [i] : []));
  const cycles = rationed.slice(checks[0], checks.at(-1));
  const mean = cycles.reduce((sum, m) => sum + m.total, 0) / cycles.length;
  console.log(`  ${"budget rule".padEnd(14)} ${f1(mean).padStart(8)}   (mean per move; checks over ${VALIDITY_BUDGET_MS} ms leave the next moves unchecked: ${checks.length - 1} of ${cycles.length} checked, one in ${f1(cycles.length / (checks.length - 1))})`);
}
