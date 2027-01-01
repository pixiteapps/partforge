// scripts/bench-stroke-drag.mjs — what surface strokes add to one move of a cage drag.
// Usage: npm run bench:stroke-drag   (Node 24)
// The gate of docs/superpowers/specs/2026-12-30-surface-strokes-design.md ("Dragging"): on
// the skin hand (src/parts/skin-hand.js, a life-size hand with 213 strokes), at most 25 ms a
// move over the same drag of that hand with no strokes.
//
// The stroked hand is the part as it ships, so its folds ease and open with the pose. The
// smooth one is the same cage, cut flat under the wrist in the same way. The kernel builds
// both at preview and delivers them with their ties. A move is what mount.js runs for one
// slider input: the pose fast path's repair(), which looks for a pose-only change first, then
// the skin controller's deform(), both on the one probe they share (probe-data.js). Every move
// is checked, as in a handle drag.
//
// Rows are medians of 20 moves of the index finger's curl, in main-thread CPU ms. "paced"
// divides by how much slower this machine is than the calibration one (test/helpers/cpu-pace.js).
//   probe         the live build probe: the part's cage and stroke code, the strokes read, both hashes
//   validity      the drag validity check, on the smooth surface
//   deform        the rest: the surface, the strokes' move, every vertex and normal placed
//   write         viewer.setSubVertices: both arrays copied, then the box and sphere
//   mat shadow    the CAD look's contact shadow, redrawn during a drag at most every 60 ms and
//                 after twelve times its own cost, and not at all while one costs over 40 ms:
//                 the average share of one move, a frame each. The smooth hand pays it and the
//                 stroked one does not, which is no saving of the strokes', so the gate is
//                 judged on the extra without that credit
// Not covered, per move: the upload of the larger arrays to the GPU, and drawing them. In a cel
// or realistic look the ground shadow is the GPU's too.
//
// The last table is of whole builds, not moves: what the strokes (meshStroked) add to one. Its
// strokes are test/helpers/skin-hand-strokes.js's: the same ones, with the folds inside the
// fingers wider and deeper and not eased by the part, so that easing has work to do.
import { BufferAttribute, BufferGeometry, Matrix4, Vector3 } from "three";
import { bootManifoldKernel } from "../src/testing/manifold.js";
import { contactShadowMask, LIVE_SHADOW_PACE } from "../src/framework/contact-shadow.js";
import { updateBounds } from "../src/framework/geometry-bounds.js";
import { RENDER_STYLES } from "../src/framework/renderStyles.js";
import { resolveParams } from "../src/framework/part-model.js";
import { createPoseFastPath } from "../src/framework/pose-fast-path.js";
import { createProbeData } from "../src/framework/probe-data.js";
import { createSkinDrag } from "../src/framework/skin/skin-drag.js";
import { meshSubdiv, meshStroked } from "../src/framework/geometry/subdiv/index.js";
import { readStrokes } from "../src/framework/geometry/subdiv/stroke-read.js";
import hand, { skinCage } from "../src/parts/skin-hand.js";
import { cpuMs, PACE } from "../test/helpers/cpu-pace.js";
import { straight, handPose, detail, CURLED, FIST } from "../test/helpers/skin-hand-strokes.js";

const MOVES = 20, WARM = 5, GATE_MS = 25;
const count = (n) => n.toLocaleString("en-US");
const timed = (steps) => { let at = cpuMs(); return steps.map((step) => { step(); const now = cpuMs(), ms = now - at; at = now; return ms; }); };
const total = (row) => row.reduce((sum, x) => sum + x, 0);
const median = (a) => { const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

// The part with no strokes: its build less `detail` and `on`.
const smoothHand = { ...hand, parts: { hand: { ...hand.parts.hand, build: (k, p, d) => {
  const cage = skinCage(k.cage, d), flat = cage.bounds().min[2] + 9;
  return k.subdiv(cage).cut(k.box({ min: [-200, -200, flat - 30], max: [200, 200, flat] }));
} } } };

const kernel = await bootManifoldKernel();
function deliver(part) {
  kernel.beginSubPart("hand");
  try {
    const m = part.parts.hand.build(kernel, part.defaults, resolveParams(part, part.defaults).d).toMesh({ quality: "preview", ties: true });
    if (!m.ties) throw new Error("the delivered mesh carries no ties");
    return { frame: "canonical", positions: m.positions, normals: m.normals, ties: m.ties };
  } finally { kernel.endSubPart(); kernel.cleanup(); }
}

// What the viewer's rebuildLiveShadow does with the drawn vertices, seen from above.
const upright = new Matrix4().makeRotationX(-Math.PI / 2), corner = new Vector3();
function matShadow(drawn) {
  const position = drawn.attributes.position, positions = new Float32Array(position.count * 3);
  for (let i = 0; i < position.count; i++) corner.fromBufferAttribute(position, i).applyMatrix4(upright).toArray(positions, i * 3);
  const box = drawn.boundingBox.clone().applyMatrix4(upright);
  contactShadowMask([{ positions, indices: null }], { min: box.min.toArray(), max: box.max.toArray() }, RENDER_STYLES.thumbnail.shadow);
}
const { minMs, budget, hitchMs } = LIVE_SHADOW_PACE, FRAME_MS = 1000 / 60;
const shadowShare = (cost, move) => (cost > hitchMs ? 0 : (cost * Math.max(FRAME_MS, move)) / Math.max(minMs, budget * cost));

// One slider drag from a delivery: ROWS' ms for each move, and what a shadow redraw costs.
const ROWS = ["probe", "validity", "deform", "write", "mat shadow"];
function drag(part) {
  const delivered = deliver(part), drawn = new BufferGeometry();
  drawn.setAttribute("position", new BufferAttribute(delivered.positions.slice(), 3));
  drawn.setAttribute("normal", new BufferAttribute(delivered.normals.slice(), 3));
  const params = { ...part.defaults };
  let version = 0, current = true, probeMs = 0, writeMs = 0, checks = [];
  const viewer = { hasSubMesh: () => true, setSubPose() {}, setSubVertices(_name, { positions, normals }) {
    [writeMs] = timed([() => { drawn.attributes.position.array.set(positions); drawn.attributes.normal.array.set(normals); updateBounds(drawn); }]);
    return true;
  } };
  const probeData = createProbeData(part, { params, getParamsVersion: () => version, onReady() {} });
  const probe = (...args) => { let out; probeMs += timed([() => { out = probeData.probe(...args); }])[0]; return out; };
  const shared = { params, getView: () => "assembly", getParamsVersion: () => version, probe };
  // The mesh cache as mount has it here: a canonical delivery, stale after every input.
  const cache = { isCurrent: () => current, frameOf: () => "canonical", readsOf: () => [], record() {}, forget() {} };
  const fastPath = createPoseFastPath(part, viewer, cache, shared);
  const skin = createSkinDrag(part, viewer, { ...shared, now: () => { checks.push(cpuMs()); return checks.at(-1); } });
  fastPath.recordDelivered("hand");
  skin.recordDelivered("hand", delivered, { view: "assembly", params: { ...params } });
  skin.validityGuard(null);   // held for the whole drag, as a handle's is
  const rows = [], shadows = [];
  for (let i = 0; i < WARM + MOVES; i++) {
    const before = { ...params };
    params.indexCurl = 30 + 2 * i; version++; current = false;
    probeMs = writeMs = 0; checks = [];
    const [move] = timed([() => {
      if (fastPath.repair().length || skin.deform({ before }).length !== 1 || skin.holdsInvalid()) throw new Error("a move was not drawn");
    }]);
    if (checks.length !== 2) throw new Error("a move went unchecked");
    const validity = checks[1] - checks[0], [shadow] = timed([() => matShadow(drawn)]);
    shadows.push(shadow);
    rows.push([probeMs, validity, move - probeMs - validity - writeMs, writeMs, shadowShare(shadow, move)]);
  }
  return { delivered, first: total(rows[0]), rows: rows.slice(WARM), shadow: median(shadows.slice(WARM)) };
}

const smooth = drag(smoothHand), stroked = drag(hand);
const [cage] = stroked.delivered.ties.cages;
console.log(`\nskin-hand, preview, Node ${process.version}, pace ${PACE.toFixed(2)}`);
console.log(`  smooth: ${count(smooth.delivered.positions.length / 3)} delivered vertices`);
console.log(`  stroked: ${count(stroked.delivered.positions.length / 3)} delivered vertices, ${count(cage.stroked.refined.indices.length / 3)} triangles before the cut, ${cage.stroked.weights.count} strokes with ${count(cage.stroked.weights.vertex.length)} weights`);
console.log(`  CPU ms a move, median of ${MOVES}    raw: stroked  smooth   extra   paced extra`);
const line = (label, value, middle = median) => {
  const [a, b] = [stroked, smooth].map(({ rows }) => middle(rows.map(value)));
  console.log(`  ${label.padEnd(36)}${[a * PACE, b * PACE, (a - b) * PACE, a - b].map((x) => x.toFixed(1).padStart(8)).join("")}`);
  return a - b;
};
ROWS.forEach((label, i) => line(label, (row) => row[i]));
// The larger of the two: a shadow the stroked hand is spared takes nothing off the gate's figure.
const extra = Math.max(line("total", total), line("total without the mat shadow", (row) => total(row.slice(0, -1))));
line("total, slowest", total, (a) => Math.max(...a));
console.log(`  one redraw of the mat shadow: stroked ${(stroked.shadow * PACE).toFixed(1)}, smooth ${(smooth.shadow * PACE).toFixed(1)}`);
console.log(`  first move, which also makes the drag state: stroked ${(stroked.first * PACE).toFixed(1)}, smooth ${(smooth.first * PACE).toFixed(1)}`);
console.log(`\n${extra <= GATE_MS ? "PASS" : "FAIL"}: strokes add ${extra.toFixed(1)} paced ms (${(extra * PACE).toFixed(1)} raw) a move against ${GATE_MS} ms`);

// What the strokes add to a whole build (meshStroked over meshSubdiv), placing them for the
// first time and with the placement kept: the tests' deeper strokes, at rest, curled and in a fist,
// where easing has work to do. Goals, not gates.
const GOALS = { preview: { first: 800, placed: 350 }, print: { first: 5000, placed: null } };
const TURNS = { preview: 5, print: 3 };
console.log(`\nwhole builds, paced CPU ms, median    smooth  first +  placed +   triangles  eased vertices`);
const missed = [];
for (const [tier, goal] of Object.entries(GOALS)) for (const [name, params] of [["at rest", {}], ["curled", CURLED], ["in a fist", FIST]]) {
  const snapshot = handPose(params), lowered = readStrokes({ detail, on: straight }, snapshot), times = [];
  let out;
  for (let i = 0; i < 1 + TURNS[tier]; i++) {   // the first warms the engine up
    const memo = new Map();
    times.push(timed([() => meshSubdiv(snapshot, tier), () => meshStroked(snapshot, tier, lowered, { memo }), () => { out = meshStroked(snapshot, tier, lowered, { memo }); }]));
  }
  const [smooth, first, placed] = [0, 1, 2].map((c) => median(times.slice(1).map((row) => row[c])));
  const extra = { first: first - smooth, placed: placed - smooth };
  const eased = out.stroked.ease?.reduce((n, x) => n + (x < 1 ? 1 : 0), 0) ?? 0;
  console.log(`  ${`${tier}, ${name}`.padEnd(34)}${[smooth, extra.first, extra.placed].map((x) => x.toFixed(0).padStart(9)).join("")}${count(out.indices.length / 3).padStart(12)}${count(eased).padStart(16)}`);
  for (const kind of ["first", "placed"]) if (goal[kind] && extra[kind] > goal[kind]) missed.push(`${tier}, ${name}, ${kind}: ${extra[kind].toFixed(0)} over ${goal[kind]}`);
}
console.log(missed.length ? `  goals missed: ${missed.join("; ")}` : "  every goal met");
