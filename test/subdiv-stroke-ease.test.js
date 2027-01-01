import { describe, expect, it } from "vitest";
import { subdivide } from "../src/framework/geometry/subdiv/surface.js";
import { FINER_ONLY } from "../src/framework/geometry/subdiv/smooth.js";
import { selfIntersections, crossingTriangles, meshTolerance, nudger, thinTriangles } from "../src/framework/geometry/subdiv/self-intersect.js";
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

describe("thinTriangles", () => {
  // Two square plates facing apart, `gap` thick between them.
  const plates = (gap) => {
    const low = [0, 1].flatMap((y) => [0, 1].map((x) => [x, y, 0])), P = [...low, ...low.map(([x, y]) => [x, y, gap])].flat();
    return { positions: Float64Array.from(P), indices: Uint32Array.from([0, 2, 1, 1, 2, 3, 4, 5, 6, 5, 7, 6]) };
  };

  it("finds skin with less body under it than asked, among the marked triangles alone", () => {
    const all = new Uint8Array(4).fill(1), found = (gap, marked = all, asked) => Array.from(thinTriangles(plates(gap), marked, 0.2, asked));
    expect(found(0.19)).toEqual([0, 1, 2, 3]);
    expect(found(0.21)).toEqual([]);
    expect(found(-0.1)).toEqual([]);   // turned round: that is air between them, not body
    expect(found(0.1, Uint8Array.of(1, 1, 0, 0))).toEqual([]);
    expect(found(0.1, all, (t) => t > 1)).toEqual([2, 3]);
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

  it("leaves a thin ridge between folds that do not cross as it was drawn", () => {
    const folds = [rimFold(-1, 1.2), rimFold(1, 1.2)], thin = place(slab, folds, { tier: "print", level: 3 });
    const go = (ease) => ({ ...moveStrokes(thin.mesh.positions, thin.mesh.indices, thin.weights, strokeAmounts({ strokes: thin.strokes }), ease), indices: thin.mesh.indices });
    expect(thinTriangles(go(null), allOf(thin.mesh), 1.2).length).toBeGreaterThan(20);
    let moves = 0;
    const out = easeStrokes((ease) => { moves++; return go(ease); }, thin.mesh, thin.weights, thin.strokes.map(strokeWidth));
    expect(out.ease).toBe(null);
    expect(moves).toBe(1);
  });

  // One pass that halves, and LAST: the least share is 0.35, whatever the sheet's thickness.
  it("does not ease a stroke further on a sheet, however thin, nor where the last step leaves enough skin", () => {
    const across = (from, depth) => ({ kind: "fold", from, path: [[-8, 0, 0], [8, 0, 0]], width: 2, depth });
    const share = (thick, ...detail) => {
      const sheet = box([40, 30, thick], [4, 3, 1]), { stroked, warnings } = meshStroked(sheet, "preview", readStrokes({ detail }, sheet), { memo: new Map() });
      expect(warnings.filter((w) => w.startsWith("subdiv: strokes eased")).length).toBe(1);
      return Math.min(...stroked.ease);
    };
    for (const t of [0.15, 0.2, 0.25, 0.3, 0.4, 0.5, 0.6, 0.65, 0.72, 0.8, 1]) {
      expect(share(t, across("+z", 1.5 * t)), `${t}, one side`).toBeCloseTo(0.35, 5);
      expect(share(t, across("+z", 1.8 * t)), `${t}, one side, deep`).toBeCloseTo(0.35, 5);
      expect(share(t, across("+z", 0.9 * t), across("-z", 0.9 * t)), `${t}, both sides`).toBeCloseTo(0.35, 5);
    }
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
  // Where a joint closes, a fold's rim or the skin between two folds is pinched to a ridge a few
  // hundredths of a mm to a few tenths thick. Easing lowers those it reaches. How many there are
  // hangs on the wobble, whose seed is the path: so this looks at SEEDS of them, 1, 2, 3 and on,
  // each with every path moved by that many ten-thousandths of a mm.
  const SEEDS = 8, moved = (seed) => detail.map((s) => ({ ...s, path: s.path.map(([x, y, z]) => [x, y, z + seed * 1e-4]) }));
  it("leaves next to no thin flap where it eased, whatever the wobble", () => {
    const left = [], before = [];
    for (let seed = 1; seed <= SEEDS; seed++) {
      const memo = new Map();
      for (const params of [CURLED, FIST]) {
        const snapshot = handPose(params), lowered = readStrokes({ detail: moved(seed), on: straight }, snapshot);
        const out = meshStroked(snapshot, "preview", lowered, { memo }), { ease, weights } = out.stroked, { indices } = out;
        expect(ease).not.toBeNull();
        const eased = (t) => [0, 1, 2].some((c) => ease[indices[3 * t + c]] < 1);
        left.push(thinArea(out, 0.2, eased));
        before.push(thinArea({ ...moveStrokes(undrawn(snapshot, "preview", lowered, memo).positions, indices, weights, strokeAmounts(lowered)), indices }, 0.2, eased));
      }
    }
    const mean = (list) => list.reduce((a, b) => a + b, 0) / list.length;
    // With no easing it is 21 to 100 mm² a pose there. What is left, 0.19 at worst and 0.028 on
    // average today, is on ridges that run on out of the eased skin: small flaps can remain. With
    // no look for thin places it is up to 4.8. Too short an easing reach fails here too.
    expect(Math.min(...before)).toBeGreaterThan(20);
    expect(Math.max(...left)).toBeLessThan(0.2);
    expect(mean(left)).toBeLessThan(0.05);
  }, 120_000);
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
