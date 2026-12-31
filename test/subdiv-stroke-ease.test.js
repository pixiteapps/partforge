import { describe, expect, it } from "vitest";
import { subdivide } from "../src/framework/geometry/subdiv/surface.js";
import { FINER_ONLY } from "../src/framework/geometry/subdiv/smooth.js";
import { selfIntersections, crossingTriangles, meshTolerance, nudger } from "../src/framework/geometry/subdiv/self-intersect.js";
import { moveStrokes } from "../src/framework/geometry/subdiv/stroke-move.js";
import { readStrokes, strokeAmounts } from "../src/framework/geometry/subdiv/stroke-read.js";
import { easeStrokes } from "../src/framework/geometry/subdiv/stroke-ease.js";
import { createCage, meshStroked, meshSubdiv } from "../src/framework/geometry/subdiv/index.js";
import { edgeCheck, volume } from "./helpers/mesh-topology.js";
import { quadSphere } from "./helpers/quad-sphere.js";
import { box, dist, at, place } from "./helpers/place-strokes.js";
import { thinArea } from "./helpers/mesh-thickness.js";
import { strokeWidth } from "../src/framework/geometry/subdiv/stroke-weigh.js";
import { straight, handPose, detail, CURLED, FIST } from "./helpers/skin-hand-strokes.js";

const allOf = (mesh) => new Uint8Array(mesh.indices.length / 3).fill(1);
const crossings = (mesh) => selfIntersections(mesh, { limit: 1e6 });

// Triangle pairs that cross, tested one by one with no tree.
function crossingPairs({ positions: P, indices: I }) {
  const corner = (t) => [0, 1, 2].map((c) => I[3 * t + c]), T = I.length / 3, pairs = [];
  const one = new Float64Array(18), two = Uint32Array.from([0, 1, 2, 3, 4, 5]);
  for (let s = 0; s < T; s++) for (let t = s + 1; t < T; t++) {
    const a = corner(s), b = corner(t);
    if (a.some((v) => b.includes(v))) continue;
    [...a, ...b].forEach((v, i) => one.set(P.subarray(3 * v, 3 * v + 3), 3 * i));
    if (selfIntersections({ positions: one, indices: two, triFace: Uint32Array.from([0, 1]) }).length) pairs.push([s, t]);
  }
  return pairs;
}

describe("crossingTriangles", () => {
  const { points, faces } = quadSphere(4);
  const top = points.reduce((best, p, i) => (p[2] > points[best][2] ? i : best), 0);
  const mesh = subdivide({ points: points.map((p, i) => (i === top ? [3, 7, -200] : p)), faces }, 2);
  const pairs = crossingPairs(mesh);

  it("gives both triangles of every crossing pair with a marked one in it, in order", () => {
    expect(pairs.length).toBeGreaterThan(20);
    for (const every of [1, 2, 3, 7, 50]) {
      const marked = allOf(mesh).map((_, t) => (t % every === 0 ? 1 : 0));
      const want = new Set(pairs.filter(([s, t]) => marked[s] || marked[t]).flat());
      expect(Array.from(crossingTriangles(mesh, marked))).toEqual([...want].sort((a, b) => a - b));
    }
    expect(crossingTriangles(mesh, new Uint8Array(mesh.indices.length / 3))).toEqual(new Uint32Array(0));
  });

  it("agrees with selfIntersections on a hand, curled", () => {
    const { mesh: smooth, weights, strokes } = place(straight.snapshot(), detail, { tier: "preview", level: 2, maxTriangles: 200_000, built: handPose(CURLED) });
    const moved = { ...moveStrokes(smooth.positions, smooth.indices, weights, strokeAmounts({ strokes })), indices: smooth.indices, triFace: smooth.triFace };
    const named = crossings(moved), found = crossingTriangles(moved, allOf(moved));
    expect(named.length).toBeGreaterThan(0);
    expect(new Set(Array.from(found, (t) => moved.triFace[t]))).toEqual(new Set(named.flat()));
    // The strokes made every one, so marking what they moved finds the same.
    const { positions: P } = smooth, { indices: I } = moved, touched = allOf(moved).map((_, t) => [0, 1, 2].some((c) => dist(at(P, I[3 * t + c]), at(moved.positions, I[3 * t + c])) > 0));
    expect(crossingTriangles(moved, touched)).toEqual(found);
  });
});

// A slab with a tight round rim, and two folds along the rim, 1 mm apart.
const slab = box([60, 40, 6], [6, 4, 1]);
const rimFold = (z, depth = 3) => ({ kind: "fold", path: [[-14, -20, z], [0, -20, z], [14, -20, z]], from: "-y", width: 1.6, depth });

describe("easing", () => {
  const detail = [rimFold(-0.5), rimFold(0.5)];
  const { mesh, weights, strokes } = place(slab, detail, { tier: "print", level: 3 });
  const move = (ease) => ({ ...moveStrokes(mesh.positions, mesh.indices, weights, strokeAmounts({ strokes }), ease), indices: mesh.indices, triFace: mesh.triFace });
  const eased = easeStrokes(move, mesh, weights, strokes.map(strokeWidth));

  it("lowers the strokes round a crossing until nothing crosses", () => {
    const first = move(null);
    expect(crossings(first).length).toBeGreaterThan(0);
    expect(crossings(mesh)).toEqual([]);
    expect(crossings(move(eased.ease))).toEqual([]);
    expect(eased.passes).toBeGreaterThan(0);
    expect(eased.passes).toBeLessThanOrEqual(8);
    expect(eased.removed).toBe(false);
    expect(eased.strokes).toEqual([0, 1]);
  });

  it("goes about a stroke's width from the crossing and no farther, and evenly", () => {
    const { indices: I, positions: P } = mesh, width = strokeWidth(strokes[0]), { ease } = eased;
    // The first look finds every crossing here: easing makes no new one.
    const first = move(null), eps = meshTolerance(P, I), nudged = nudger(I, eps)(first.positions, first.normals);
    const met = [...new Set(Array.from(crossingTriangles(first, allOf(mesh), { eps, nudged }), (t) => [I[3 * t], I[3 * t + 1], I[3 * t + 2]]).flat())];
    const away = Float64Array.from(ease, (_, v) => Math.min(...met.map((m) => dist(at(P, v), at(P, m)))));
    let touched = 0, far = 0;
    ease.forEach((x, v) => {
      if (away[v] >= width) { expect(x).toBe(1); far++; } else if (x < 1) touched = Math.max(touched, away[v]);
      if (away[v] === 0) expect(x).toBeLessThanOrEqual(0.5);
    });
    expect(touched).toBeGreaterThan(0.8 * width);
    expect(far).toBeGreaterThan(ease.length / 2);
    // Along any edge the change is no more than an even fall over half the width.
    for (let i = 0; i < I.length; i++) {
      const a = I[i], b = I[i % 3 === 2 ? i - 2 : i + 1];
      expect(Math.abs(ease[a] - ease[b])).toBeLessThan((2 * dist(at(P, a), at(P, b))) / width);
    }
  });

  it("has nothing to do where nothing crosses", () => {
    const shallow = strokeAmounts({ strokes }).map(() => 0.2);
    const gentle = (ease) => ({ ...moveStrokes(mesh.positions, mesh.indices, weights, shallow, ease), indices: mesh.indices });
    const out = easeStrokes(gentle, mesh, weights, strokes.map(strokeWidth));
    expect(out).toMatchObject({ ease: null, passes: 0, removed: false, strokes: [] });
    expect(out.moved).toEqual(gentle(null));
  });

  it("removes the strokes where 8 passes do not clear them, and gives back the smooth surface there", () => {
    const out = meshStroked(slab, "preview", { on: null, strokes: strokes.map((s) => ({ ...s, amount: 4000 })) }, { memo: new Map() });
    const { ease } = out.stroked;
    expect(crossings(out)).toEqual([]);
    expect(edgeCheck(out.indices)).toEqual({ boundary: 0, nonManifold: 0, misoriented: 0 });
    expect(volume(out.positions, out.indices)).toBeGreaterThan(0);
    expect(ease.some((x) => x === 0)).toBe(true);
    expect(ease.some((x) => x > 0 && x < 1)).toBe(true);
    expect(out.warnings).toEqual(["subdiv: strokes eased where the surface would pass through itself: detail[0], detail[1]"]);
    const far = strokeAmounts({ strokes }).fill(4000);
    const over = easeStrokes((e) => ({ ...moveStrokes(mesh.positions, mesh.indices, weights, far, e), indices: mesh.indices }), mesh, weights, strokes.map(strokeWidth));
    expect(over).toMatchObject({ passes: 8, removed: true, strokes: [0, 1] });
  });
});

describe("easing a bent hand", () => {
  // A fold lowered in part of its width leaves its rim, or the skin between it and the next
  // fold, standing as a flap a few hundredths of a mm to a few tenths thick.
  it.each([["curled", CURLED], ["in a fist", FIST]])("leaves no thin flap where it eased, %s", (_name, params) => {
    const snapshot = handPose(params), out = meshStroked(snapshot, "preview", readStrokes({ detail, on: straight }, snapshot)), { ease } = out.stroked;
    expect(ease).not.toBeNull();
    const area = thinArea(out, 0.2, (t) => [0, 1, 2].some((c) => ease[out.indices[3 * t + c]] < 1));
    // The fist reads 0.093 today: four thin triangles. A change to the skin hand's look may trip
    // this. Look at the flap before raising the bound, and never past 0.14: that would let an
    // easing reach that is too short pass.
    // This holds for the wobble these paths draw, not for every one: with other wobble seeds easing
    // leaves up to 3.8 mm² of flap here. So a change to the seed fails this for a real reason.
    expect(area).toBeLessThan(0.1);
  });
});

// The mesh as it is with its strokes placed and not drawn, and every pair of triangles that
// crosses in a mesh, by selfIntersections alone.
const undrawn = (snapshot, tier, lowered, memo) => meshStroked(snapshot, tier, { ...lowered, strokes: lowered.strokes.map((s) => ({ ...s, amount: 0 })) }, { memo });
const crossingPairNames = ({ positions, indices }) => new Set(selfIntersections({ positions, indices, triFace: Uint32Array.from({ length: indices.length / 3 }, (_, t) => t) }, { limit: 1e7 }).map(String));
const saysThrough = (out) => out.warnings.filter((w) => w.startsWith("subdiv: the body passes through itself"));
const saysEased = (out) => out.warnings.filter((w) => w.startsWith("subdiv: strokes eased"));

describe("a body that crosses itself without its strokes", () => {
  it("has its bends eased all the same, and only its own crossings left: a hand with one finger in another", () => {
    const at0 = straight.snapshot().points, curled = handPose(CURLED);
    // The index finger pushed sideways, from its base up, 8 mm into the middle finger.
    const points = curled.points.map(([x, y, z], i) => [x - (at0[i][0] > 25 ? 8 * Math.min(1, Math.max(0, (at0[i][2] - 100) / 30)) : 0), y, z]);
    const snapshot = { ...curled, points }, lowered = readStrokes({ detail, on: straight }, snapshot), memo = new Map();
    const out = meshStroked(snapshot, "preview", lowered, { memo }), own = crossingPairNames(undrawn(snapshot, "preview", lowered, memo));
    expect(own.size).toBeGreaterThan(100);
    expect([...crossingPairNames(out)].filter((pair) => !own.has(pair))).toHaveLength(0);
    expect(saysThrough(out)).toEqual(meshSubdiv(snapshot, "preview").warnings);
    expect(saysThrough(out)).toHaveLength(1);
    expect(saysThrough(out)[0].endsWith(FINER_ONLY)).toBe(false);   // the smooth body's own: a drag goes back for it
    expect(saysEased(out)).toHaveLength(1);
    // The little finger is far from it, and is eased just as in the sound hand.
    const sound = meshStroked(curled, "preview", lowered, { memo }), pinky = new Set();
    out.indices.forEach((v, i) => { if (snapshot.ids[out.triFace[Math.floor(i / 3)]].startsWith("pinky")) pinky.add(v); });
    const there = (mesh) => Array.from(pinky, (v) => mesh.stroked.ease[v]);
    expect(there(sound).some((x) => x < 1)).toBe(true);
    expect(there(out)).toEqual(there(sound));
  });

  // A box bent round until its inner side just crosses: the smooth body's own mesh does not
  // show it, and the finer one with strokes does. The box is its own mirror image, so edges
  // there meet exactly and any move can make them cross: this stroke does not.
  const on = createCage({ box: { size: [24, 20, 24], segs: [2, 1, 1] } });
  const bent = (angle) => {
    const { points, ...rest } = on.snapshot(), radius = 24 / angle;
    return { ...rest, points: points.map(([x, y, z]) => [(radius - z) * Math.sin(x / radius), y, radius - (radius - z) * Math.cos(x / radius)]) };
  };
  const skim = (x, width, from = "+z") => [{ kind: "soft", from, path: [[x, -6, 0], [x, 6, 0]], width, height: 0.01 }];
  const isMoved = (from, to, t) => [0, 1, 2].some((c) => dist(at(from.positions, to.indices[3 * t + c]), at(to.positions, to.indices[3 * t + c])) > 0);

  // The last one skims only some of the pairs that cross.
  it.each([["preview", 2.85, skim(0, 12)], ["print", 2.9, skim(0, 12)], ["print", 2.92, skim(3, 8), { pairs: 14, touched: 10 }]])("blames no stroke for a crossing only the finer mesh shows, and names it: %s, bent by %s", (tier, angle, detail, counts) => {
    const snapshot = bent(angle), lowered = readStrokes({ detail, on }, snapshot), memo = new Map();
    expect(meshSubdiv(snapshot, tier).warnings.join()).not.toMatch(/passes through itself/);
    const out = meshStroked(snapshot, tier, lowered, { memo }), plain = undrawn(snapshot, tier, lowered, memo), own = crossingPairNames(plain);
    expect(own.size).toBeGreaterThan(0);
    if (counts) expect({ pairs: own.size, touched: [...own].filter((pair) => pair.split(",").some((t) => isMoved(plain, out, Number(t)))).length }).toEqual(counts);
    expect([...crossingPairNames(out)].filter((pair) => !own.has(pair))).toHaveLength(0);
    expect(out.stroked.ease).toBeNull();
    expect(out.positions).not.toEqual(plain.positions);
    expect(saysEased(out)).toEqual([]);
    expect(saysThrough(out)).toEqual([expect.stringMatching(/ between [+-]\w:\d,\d and [+-]\w:\d,\d/)]);
    expect(saysThrough(out)[0].endsWith(FINER_ONLY)).toBe(true);
  });

  it("judges what the strokes left alone by the whole mesh's tolerance, not by its own smaller box's", () => {
    // A stroke on the outer side, clear of the inner one. The box is bent to just where the
    // crossing is within the tolerance: the body says nothing, so its strokes do not either.
    const outer = skim(0, 14, "-z"), memo = new Map();
    const build = (angle, draw) => { const snapshot = bent(angle); return draw(snapshot, readStrokes({ detail: outer, on }, snapshot)); };
    const plain = (angle) => build(angle, (snapshot, lowered) => undrawn(snapshot, "print", lowered, memo));
    let crosses = 2.7, clear = 2.72;
    expect([crosses, clear].map((angle) => saysThrough(plain(angle)).length)).toEqual([1, 0]);
    for (let i = 0; i < 50; i++) {
      const angle = (crosses + clear) / 2;
      if (saysThrough(plain(angle)).length) crosses = angle; else clear = angle;
    }
    const out = build(clear, (snapshot, lowered) => meshStroked(snapshot, "print", lowered, { memo }));
    expect(out.positions).not.toEqual(plain(clear).positions);
    expect(out.warnings).toEqual([]);
  });
});
