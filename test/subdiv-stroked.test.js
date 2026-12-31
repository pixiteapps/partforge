import { describe, expect, it } from "vitest";
import { createCage, meshSubdiv, meshStroked } from "../src/framework/geometry/subdiv/index.js";
import { levelFor, subdivPlan, SUBDIV_TOLERANCE } from "../src/framework/geometry/subdiv/surface.js";
import { selfIntersections } from "../src/framework/geometry/subdiv/self-intersect.js";
import { MAX_REFINE_LEVEL } from "../src/framework/geometry/subdiv/refine.js";
import { readStrokes } from "../src/framework/geometry/subdiv/stroke-read.js";
import { edgeCheck, volume } from "./helpers/mesh-topology.js";
import { straight, handPose, detail as handDetail, CURLED, FIST } from "./helpers/skin-hand-strokes.js";

const CLOSED = { boundary: 0, nonManifold: 0, misoriented: 0 };
const boxCage = (size = [40, 30, 20], segs = [3, 2, 2]) => createCage({ box: { size, segs } });
const fold = (more) => ({ kind: "fold", path: [[-10, 0, 10], [10, 0, 10]], from: "+z", width: 2, depth: 0.5, ...more });
const soft = (more) => ({ kind: "soft", path: [[0, 4, 10], [8, 6, 10]], from: "+z", width: 6, height: 1, ...more });
const panel = (more) => ({ kind: "panel", path: [[-8, -9, 0], [8, -9, 0], [8, -4, 0], [-8, -4, 0]], from: "+z", height: 0.4, ...more });

function build(cage, options, tier = "preview", { memo = new Map(), maxTriangles } = {}) {
  const snapshot = cage.snapshot?.() ?? cage;
  const out = meshStroked(snapshot, tier, readStrokes(options, snapshot), { memo, maxTriangles });
  expect(edgeCheck(out.indices)).toEqual(CLOSED);
  expect(volume(out.positions, out.indices)).toBeGreaterThan(0);
  return out;
}
const where = (P, v) => `${Math.round(P[3 * v] * 1e4)},${Math.round(P[3 * v + 1] * 1e4)},${Math.round(P[3 * v + 2] * 1e4)}`;
// The mesh as a set of triangles, each with what it is labelled, whatever their order.
const triangles = ({ positions: P, indices: I }, label) => new Set(Array.from({ length: I.length / 3 }, (_, t) =>
  `${[0, 1, 2].map((c) => where(P, I[3 * t + c])).sort().join(" ")} ${label(t)}`));

describe("a stroked mesh", () => {
  const cage = boxCage(), smooth = meshSubdiv(cage.snapshot(), "preview");

  it("is what meshSubdiv returns, with the strokes drawn and what a drag needs", () => {
    const out = build(cage, { detail: [fold(), soft(), panel()] });
    expect(Object.keys(out).sort()).toEqual([...Object.keys(smooth), "stroked"].sort());
    expect(Object.keys(out.stroked).sort()).toEqual(["ease", "refined", "weights"]);
    expect(out).toMatchObject({ level: smooth.level, warnings: [], stroked: { ease: null } });
    expect(out.indices.length).toBeGreaterThan(smooth.indices.length);
    expect(out.stroked.refined.vertexCount).toBe(out.positions.length / 3);
    // The top is at 10 mm less what the rounding takes: the soft stroke stands over it.
    const top = (P) => P.filter((_, i) => i % 3 === 2).reduce((a, b) => Math.max(a, b));
    expect(top(out.positions) - top(smooth.positions)).toBeGreaterThan(0.6);
    expect(selfIntersections(out)).toEqual([]);
  });

  it("is the same at every call", () => {
    const [a, b] = [0, 1].map(() => build(cage, { detail: [fold({ wobble: 1 }), soft(), panel()] }, "print"));
    expect(a).toEqual(b);
  });

  it("needs a quality it knows, as meshSubdiv does", () => {
    expect(() => build(cage, { detail: [fold()] }, "draft")).toThrow('subdiv: quality must be "preview" or "print", not "draft"');
  });
});

describe("a body that is not sound without its strokes", () => {
  const through = boxCage([20, 20, 20], [1, 1, 1]);
  through.extrude("+x:0,0", { by: -26, scale: 0.5 });
  const options = { detail: [fold({ path: [[-3, 0, 0], [3, 0, 0]] })] };

  it("gives today's message at preview and today's error at print", () => {
    const { warnings } = meshSubdiv(through.snapshot(), "preview");
    expect(warnings.some((w) => w.includes("passes through itself"))).toBe(true);
    const snapshot = through.snapshot(), out = meshStroked(snapshot, "preview", readStrokes(options, snapshot));
    expect(out.warnings.slice(0, warnings.length)).toEqual(warnings);
    expect(out.warnings.some((w) => w.includes("eased"))).toBe(false);
    const thrown = (run) => { try { run(); } catch (err) { return err.message; } return null; };
    const today = thrown(() => meshSubdiv(snapshot, "print"));
    expect(today).toMatch(/passes through itself/);
    expect(thrown(() => meshStroked(snapshot, "print", readStrokes(options, snapshot)))).toBe(today);
  });
});

describe("strokes that cannot be drawn", () => {
  it("are named and left out, and the others are drawn", () => {
    const cage = boxCage(), miss = fold({ name: "x", path: [[0, 25, 0], [0, 0, 0]] });
    const alone = build(cage, { detail: [soft()] }), out = build(cage, { detail: [miss, soft(), fold({ path: [[3, 90, 0], [0, 0, 0]] })] });
    expect(out.warnings).toHaveLength(2);
    expect(out.warnings[0]).toMatch(/^subdiv: stroke "x" was left out: point 0 misses the body by 1\d mm$/);
    expect(out.warnings[1]).toMatch(/^subdiv: stroke "detail\[2\]" was left out: point 0 misses the body by 7\d mm$/);
    expect(out.positions).toEqual(alone.positions);
    expect(build(cage, { detail: [miss] }).positions).toEqual(meshSubdiv(cage.snapshot(), "preview").positions);
  });

  it("are named once when only the finer mesh shows it", () => {
    // A ring's tube: an outline round it has the one skin on both sides.
    const U = 12, V = 6, id = (u, v) => (u % U) * V + (v % V), points = [], faces = [];
    for (let u = 0; u < U; u++) for (let v = 0; v < V; v++) {
      const a = (2 * Math.PI * u) / U, b = (2 * Math.PI * v) / V, r = 10 + 4 * Math.cos(b);
      points.push([r * Math.cos(a), r * Math.sin(a), 4 * Math.sin(b)]);
      faces.push([id(u, v), id(u + 1, v), id(u + 1, v + 1), id(u, v + 1)]);
    }
    const loop = panel({ name: "band", from: undefined, path: Array.from({ length: 12 }, (_, i) => [10 + 4 * Math.cos(i * Math.PI / 6), 0, 4 * Math.sin(i * Math.PI / 6)]) });
    const out = build(createCage({ mesh: { points, faces } }), { detail: [loop] });
    expect(out.warnings).toEqual(['subdiv: stroke "band" was left out: its path encloses none of the surface']);
  });

  it("are named when they are too small to move a vertex, and not when they are turned off", () => {
    // The mesh may not get finer here, and a line this narrow and short passes between vertices.
    const dot = (more) => fold({ name: "dot", path: [[1.3, 1.1, 0], [1.32, 1.1, 0]], width: 0.01, ...more }), cage = boxCage([400, 300, 200], [1, 1, 1]);
    const said = (stroke) => build(cage, { detail: [stroke] }).warnings.filter((w) => w.includes("stroke"));
    const told = ['subdiv: stroke "dot" was left out: it is too small for the mesh to show'];
    expect(said(dot())).toEqual(told);
    expect(said(dot({ depth: 0 }))).toEqual([]);
    // One placement serves both.
    const memo = new Map();
    for (const depth of [0, 0.5, 0]) expect(build(cage, { detail: [dot({ depth })] }, "preview", { memo }).warnings.filter((w) => w.includes("left out"))).toEqual(depth ? told : []);
    expect(memo.size).toBe(1);
  });

  // The remedies ERROR-PATTERNS.md gives for each message.
  it("are drawn once the advice for being too small is followed", () => {
    const left = (cage, stroke) => build(cage, { detail: [fold(stroke)] }).warnings.filter((w) => w.includes("left out")).map((w) => w.split("left out: ")[1]);
    const line = (length, width, more) => ({ name: "dot", path: [[1.3, 1.1, 0], [1.3 + length, 1.1, 0]], width, ...more });
    const plate = boxCage([40, 40, 20], [4, 4, 2]), short = (length, more) => ({ name: "short", path: [[-2.2, 3.3, 0], [-2.2 + length, 3.3, 0]], width: 8, ...more });
    expect(left(plate, short(0.2))).toEqual(["it is too short for its fade to show"]);
    expect(left(plate, short(0.2, { fade: 0 }))).toEqual([]);
    expect(left(plate, short(8))).toEqual([]);
    const block = (segs) => boxCage([400, 300, 200], segs);
    expect(left(block([1, 1, 1]), line(0.27, 0.03))).toEqual(["it is too small for the mesh to show"]);
    expect(left(block([1, 1, 1]), line(0.27, 0.03, { fade: 0 }))).toEqual([]);
    expect(left(block([1, 1, 1]), line(2.7, 0.3))).toEqual([]);
    expect(left(block([8, 8, 8]), line(0.27, 0.03))).toEqual([]);
  });

  it("never stop a sound body, whatever their size", () => {
    for (const height of [-1000, 1000, 1e6, -1e6, 1e39, -1e39, 1e200, -1e200, 1e308, -1e308]) {
      const all = [[-8, 0, 0], [8, 0, 0]], out = build(boxCage(), { detail: [soft({ path: all, width: 200, height }), soft({ path: all, width: 200, height }), fold({ depth: Math.abs(height) })] });
      expect(out.positions.every(Number.isFinite)).toBe(true);
      expect(selfIntersections(out)).toEqual([]);
      expect(out.warnings).toHaveLength(1);
      expect(out.warnings[0]).toMatch(/^subdiv: strokes eased where the surface would pass through itself: /);
    }
  });
});

describe("strokes too high for the kernel's 32-bit numbers", () => {
  const cut = boxCage([60, 40, 10], [2, 2, 2]);
  cut.extrude("+x:0,0", { by: -78, scale: 0.5 });
  it.each([["a sound body", boxCage([100, 40, 10], [8, 3, 1]), [-35, -25]], ["a body that crosses itself", cut, [-3, 3]]])("are taken off %s", (_name, cage, [from, to]) => {
    const snapshot = cage.snapshot(), bump = (height) => soft({ name: "bump", path: [[from, 0, 0], [to, 0, 0]], width: 6, height });
    const made = (height) => meshStroked(snapshot, "preview", readStrokes({ detail: [bump(height)] }, snapshot));
    const smooth = made(0).positions;
    for (const height of [1e39, 1e200, 1e300]) {
      const out = made(height);
      expect(out.positions).toEqual(smooth);
      expect(out.warnings.filter((w) => w.includes("eased"))).toEqual(["subdiv: strokes eased where the surface would pass through itself: bump"]);
    }
    // One the kernel can hold is drawn.
    expect(made(0.2).positions).not.toEqual(smooth);
  });
});

describe("the cage in `on`", () => {
  // Every point nudged by its own amount, so that no quad's two diagonals are equally long.
  const nudged = (move = (p) => p) => {
    const { points, faces, creases } = boxCage().snapshot(), off = (i, c) => 1.5 * Math.sin(12.9 * i + 7.7 * c + 1);
    return createCage({ mesh: { points: points.map((p, i) => move(p.map((x, c) => x + off(i, c)))), faces, creases } });
  };
  const drawn = () => nudged(), posed = () => nudged(([x, y, z]) => [x, y, z + 0.01 * (x + 20) ** 2]);
  const reordered = (snapshot) => {
    const turned = snapshot.faces.map((f, i) => [...f.slice(i % 4), ...f.slice(0, i % 4)]), order = turned.map((_, i) => (i * 7 + 3) % turned.length);
    return createCage({ mesh: { points: snapshot.points, faces: order.map((i) => turned[i]), creases: snapshot.creases } });
  };
  const detail = [fold(), soft(), panel()];

  it.each([["smooth", false], ["creased", true]])("may list its faces in another order: %s", (_name, creased) => {
    const [on, built] = [drawn(), posed()];
    if (creased) for (const c of [on, built]) c.crease(c.faces().slice(0, 3));
    const same = build(built, { detail, on }), other = build(built, { detail, on: reordered(on.snapshot()) });
    const label = (out) => (t) => `${out.triFace[t]} ${out.triRegion?.[t]}`;
    const [mine, theirs] = [triangles(same, label(same)), triangles(other, label(other))];
    expect(theirs.size).toBe(mine.size);
    expect([...theirs].filter((t) => !mine.has(t))).toEqual([]);
    // Each triangle names the built cage's face it is on, and that face's part.
    const smooth = meshSubdiv(built.snapshot(), "preview"), corners = new Map(), partOf = new Map();
    smooth.triFace.forEach((f, t) => { partOf.set(f, smooth.triRegion?.[t]); for (let c = 0; c < 3; c++) { const v = smooth.indices[3 * t + c]; corners.set(v, (corners.get(v) ?? new Set()).add(f)); } });
    for (const out of [same, other]) {
      const unmoved = on.snapshot().points.length;
      out.triFace.forEach((f, t) => {
        for (let c = 0; c < 3; c++) { const v = out.indices[3 * t + c]; if (v < unmoved) expect(corners.get(v).has(f)).toBe(true); }   // the cage's own points keep their numbers
        expect(out.triRegion?.[t]).toBe(partOf.get(f));
      });
      expect([out.regions, out.creasePairs]).toEqual([smooth.regions, smooth.creasePairs]);
      expect(new Set(out.triFace).size).toBe(built.snapshot().faces.length);
    }
    if (creased) expect(same.regions).toBeGreaterThan(1);
  });

  it("gives the diagonals, and the finer of the two cages' levels", () => {
    const flat = boxCage([40, 30, 20], [1, 1, 1]), big = boxCage([160, 120, 80], [1, 1, 1]);
    const level = (c) => levelFor(c.snapshot(), SUBDIV_TOLERANCE.preview, { maxTriangles: 200_000 }).level;
    expect(level(big)).toBeGreaterThan(level(flat));
    for (const [on, built] of [[flat, big], [big, flat]]) expect(build(built, { detail: [soft({ width: 20 })], on }).level).toBe(level(big));
    // A leaning cage's quads are cut along other diagonals. A stroke far off leaves them alone.
    const upright = drawn(), leaning = nudged(([x, y, z]) => [x + 1.2 * z, y + 0.8 * z, z]);
    const out = build(leaning, { detail: [fold({ path: [[-1, 0, 0], [1, 0, 0]], from: "-z", width: 8 })], on: upright });
    const of = (c) => triangles({ positions: out.positions, indices: subdivPlan(c.snapshot(), out.level).indices }, () => "");
    const shared = (c) => { const mine = triangles(out, () => ""); return [...of(c)].filter((t) => mine.has(t)).length; };
    expect(shared(upright)).toBeGreaterThan(shared(leaning));
  });
});

describe("a mesh coarser than the strokes ask for", () => {
  const many = Array.from({ length: 9 }, (_, i) => fold({ path: [[-14, 2.5 * i - 10, 0], [14, 2.5 * i - 10, 0]], width: 0.4, depth: 0.1 }));

  it("is a warning at print, not at preview", () => {
    const limit = { maxTriangles: 20_000 }, out = build(boxCage(), { detail: many }, "print", limit), { scale } = out.stroked.refined;
    expect(scale).toBeGreaterThan(1);
    expect(out.indices.length / 3).toBeLessThanOrEqual(20_000);
    expect(out.warnings).toEqual([`subdiv: the strokes are drawn with edges ${Number(scale.toPrecision(2))} times longer than they need, to stay within 20000 triangles — use fewer or wider strokes`]);
    expect(build(boxCage(), { detail: many }, "preview", limit).warnings).toEqual([]);
    expect(build(boxCage(), { detail: [fold()] }, "print").warnings).toEqual([]);
  });

  it("is one too where a cage face can split no further", () => {
    const wide = boxCage([400, 300, 200], [1, 1, 1]), short = fold({ path: [[-2, 0, 0], [2, 0, 0]], width: 0.5, depth: 0.1 });
    const out = build(wide, { detail: [short] }, "print");
    expect(out.stroked.refined).toMatchObject({ scale: 1, level: MAX_REFINE_LEVEL });
    const said = out.warnings.filter((w) => w.includes("strokes"));
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(/^subdiv: the strokes are drawn with edges [\d.]+ times longer than they need, because a cage face splits only so far — split the cage into more faces there, or use wider strokes$/);
    expect(build(wide, { detail: [short] }, "preview").warnings.filter((w) => w.includes("strokes"))).toEqual([]);
  });

  it("still draws the strokes when the smooth surface alone is past the limit", () => {
    const out = build(boxCage(), { detail: [soft({ width: 12, height: 2 })] }, "print", { maxTriangles: 100 });
    const smooth = meshSubdiv(boxCage().snapshot(), "print", { maxTriangles: 100 });
    expect(out.triFace).toEqual(smooth.triFace);   // the same quads, some cut the other way
    const moved = out.positions.reduce((most, x, i) => Math.max(most, Math.abs(x - smooth.positions[i])), 0);
    expect(moved).toBeGreaterThan(0.5);
  });
});

describe("the memo", () => {
  it("keeps a placement while only amounts change, or, with `on`, the pose", () => {
    const memo = new Map(), on = boxCage(), a = build(boxCage(), { detail: [fold(), soft()] }, "preview", { memo });
    const b = build(boxCage(), { detail: [fold({ depth: 0.2 }), soft({ height: -1 })] }, "preview", { memo });
    expect(b.stroked.refined).toBe(a.stroked.refined);
    expect(b.stroked.weights).toBe(a.stroked.weights);
    expect(b.positions).not.toEqual(a.positions);
    expect(b.positions).toEqual(build(boxCage(), { detail: [fold({ depth: 0.2 }), soft({ height: -1 })] }).positions);
    const bent = boxCage();
    bent.move("+x:0,0", [0.5, 0, 0]);
    const [c, d] = [on, bent].map((cage) => build(cage, { detail: [fold()], on }, "preview", { memo }));
    expect(d.stroked.refined).toBe(c.stroked.refined);
    // Without `on` the strokes lie on the built cage, so another pose is another placement.
    const e = build(bent, { detail: [fold()] }, "preview", { memo });
    expect(e.stroked.refined).not.toBe(build(on, { detail: [fold()] }, "preview", { memo }).stroked.refined);
    expect(e.positions).toEqual(build(bent, { detail: [fold()] }).positions);
  });

  it("holds the last four, and says again what was left out", () => {
    const memo = new Map(), widths = [2, 3, 4, 5], miss = fold({ name: "x", path: [[0, 90, 0], [0, 0, 0]] });
    const at = (width) => build(boxCage(), { detail: [fold({ width }), miss] }, "preview", { memo });
    const first = widths.map(at);
    expect(at(2).stroked.refined).toBe(first[0].stroked.refined);
    expect(at(2).warnings).toEqual(first[0].warnings);
    at(6);   // pushes out the one used longest ago: 3, not 2
    expect(memo.size).toBe(4);
    expect(at(2).stroked.refined).toBe(first[0].stroked.refined);
    expect(at(3).stroked.refined).not.toBe(first[1].stroked.refined);
  });

  it("holds one print placement, and neither tier pushes the other's out", () => {
    const memo = new Map(), at = (width, tier) => build(boxCage(), { detail: [fold({ width })] }, tier, { memo }).stroked.refined;
    const previews = [2, 3, 4, 5].map((width) => at(width, "preview")), print = at(2, "print");
    expect(at(2, "print") === print).toBe(true);
    const other = at(3, "print");
    expect(memo.size).toBe(5);
    expect(previews.map((refined, i) => at(i + 2, "preview") === refined)).toEqual([true, true, true, true]);
    at(6, "preview");
    expect(memo.size).toBe(5);
    expect(at(3, "print") === other).toBe(true);
    expect(at(2, "print") === print).toBe(false);
  });
});

describe("a hand", () => {
  const memo = new Map(), on = straight;
  const POSES = [["at rest", {}], ["curled", CURLED], ["in a fist", FIST]];
  const easedCount = ({ stroked: { ease } }) => ease?.reduce((n, x) => n + (x < 1 ? 1 : 0), 0) ?? 0;
  // Easing looks only at what it moved, so this looks at everything.
  it.each(POSES)("crosses itself nowhere, %s", (_name, params) => {
    const out = build(handPose(params), { detail: handDetail, on }, "preview", { memo });
    expect(selfIntersections(out)).toEqual([]);
    expect(out.warnings.filter((w) => !w.startsWith("subdiv: strokes eased where the surface would pass through itself: "))).toEqual([]);
    expect(out.indices.length / 3).toBeLessThanOrEqual(200_000);
    expect(easedCount(out) > 5000).toBe(params !== POSES[0][1]);   // bent, it would cross but for easing
  });

  it.each(POSES)("crosses itself nowhere at print, %s", (_name, params) => {
    const out = build(handPose(params), { detail: handDetail, on }, "print", { memo });
    expect(selfIntersections(out)).toEqual([]);
    expect(out.indices.length / 3).toBeLessThanOrEqual(1_500_000);
    expect(easedCount(out) > 20_000).toBe(params !== POSES[0][1]);
  }, 60_000);

  it("is eased about as much, and as far, at preview as at print", () => {
    const [a, b] = ["preview", "print"].map((tier) => {
      const { stroked: { ease, refined }, positions: P } = build(handPose(CURLED), { detail: handDetail, on }, tier, { memo });
      let area = 0;
      for (let i = 0; i < refined.indices.length; i += 3) {
        const v = refined.indices.subarray(i, i + 3), [p, q, r] = Array.from(v, (x) => P.subarray(3 * x, 3 * x + 3));
        const share = 1 - (ease[v[0]] + ease[v[1]] + ease[v[2]]) / 3, [x, y] = [q, r].map((e) => e.map((n, c) => n - p[c]));
        area += (share * Math.hypot(x[1] * y[2] - x[2] * y[1], x[2] * y[0] - x[0] * y[2], x[0] * y[1] - x[1] * y[0])) / 2;
      }
      return area;   // mm² of skin, each by the share it was lowered
    });
    expect(a / b).toBeGreaterThan(0.75);
    expect(a / b).toBeLessThan(1.33);
  }, 60_000);
});
