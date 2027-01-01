// The build probe on k.subdiv(cage, { detail, on }) (docs/superpowers/specs/2026-12-30-
// surface-strokes-design.md, "Dragging"). Its baseHash covers every stroke, so a change of
// one alone is a change of the build to everything that compares it: the viewer's fast path,
// a preview's handles and baked animation, the sweeps and motion coverage. Its shapeHash
// leaves out what a drag can follow: the cage's points and the strokes' amounts.
import { describe, test, expect } from "vitest";
import { probeSubPartPose } from "../src/framework/pose-probe-core.js";
import { probePoses } from "../src/framework/pose-probe.js";
import { createCage } from "../src/framework/geometry/subdiv/cage.js";
import { readStrokes } from "../src/framework/geometry/subdiv/stroke-read.js";
import { topologyKey } from "../src/framework/geometry/subdiv/surface.js";
import { h } from "../src/framework/geometry/solid-hash.js";
import { previewHandles } from "../src/framework/preview-pose.js";
import { createPreviewCages } from "../src/framework/preview-cage.js";
import { samplePreviewAnimation } from "../src/framework/preview-animation.js";
import { motionParams } from "../src/framework/collide/motion-coverage.js";
import { motionOf, scanMotion } from "../src/framework/collide/sweep-targets.js";

const probe = (build, p = {}) => probeSubPartPose({ build }, { view: "v", p, d: {} }, { scope: "build" });
const boxCage = (make, { tall = 0, wide = 40 } = {}) => {
  const c = make({ box: { size: [wide, 30, 20], segs: [3, 2, 2] } });
  c.move("+z:1,1", [0, 0, tall]);
  return c;
};
const FOLD = { kind: "fold", path: [[-10, 0, 10], [10, 0, 10]], from: "+z", width: 2, depth: 0.5 };
const SOFT = { kind: "soft", path: [[0, 4, 10], [8, 6, 10]], from: "+z", width: 6, height: 1 };
const body = ({ tall, on = {}, detail = [FOLD, SOFT] } = {}) => probe((k) =>
  k.subdiv(boxCage(k.cage, { tall }), { detail, on: on && boxCage(k.cage, on) }));

describe("a stroked k.subdiv in the build probe", () => {
  const rest = body();

  test("is trusted, and the entry's cage carries its strokes as readStrokes gives them", () => {
    expect(rest).toMatchObject({ trusted: true, cagePosable: true });
    const cage = boxCage(createCage), snapshot = cage.snapshot();
    expect(rest.cages).toEqual([{ ...snapshot, strokes: readStrokes({ detail: [FOLD, SOFT], on: cage }, snapshot) }]);
  });

  test.each([
    ["the cage's points", { tall: 3 }],
    ["a fold's depth", { detail: [{ ...FOLD, depth: 0.8 }, SOFT] }],
    ["a soft stroke's height, to below the surface", { detail: [FOLD, { ...SOFT, height: -1 }] }],
  ])("%s: another build of the same shape", (_n, change) => {
    const next = body(change);
    expect(next.shapeHash).toBe(rest.shapeHash);
    expect(next.baseHash).not.toBe(rest.baseHash);
  });

  test.each([
    ["a path", { detail: [{ ...FOLD, path: [[-10, 0, 10], [10, 1, 10]] }, SOFT] }],
    ["a width", { detail: [{ ...FOLD, width: 2.5 }, SOFT] }],
    ["`from`", { detail: [{ ...FOLD, from: [0, 0.1, 1] }, SOFT] }],
    ["a rim", { detail: [{ ...FOLD, rim: 0.5 }, SOFT] }],
    ["the number of strokes", { detail: [FOLD] }],
    ["their order", { detail: [SOFT, FOLD] }],
    ["the points of `on`", { on: { tall: 2 } }],
    ["`on` left out", { on: null }],
    ["no strokes at all", { detail: [] }],
  ])("%s: another shape", (_n, change) => {
    const next = body(change);
    expect(next.trusted).toBe(true);
    expect(next.shapeHash).not.toBe(rest.shapeHash);
    expect(next.baseHash).not.toBe(rest.baseHash);
  });

  test("with no `on` the strokes ride on the cage being built: its points move, its shape stays", () => {
    const [a, b] = [0, 3].map((tall) => body({ on: null, tall }));
    expect(b.shapeHash).toBe(a.shapeHash);
    expect(b.baseHash).not.toBe(a.baseHash);
  });

  test.each([
    ["an unknown key", (k) => k.subdiv(boxCage(k.cage), { detail: [{ ...FOLD, deep: 1 }] })],
    ["no path", (k) => k.subdiv(boxCage(k.cage), { detail: [{ kind: "fold", width: 2, depth: 1 }] })],
    ["`on` with other faces", (k) => k.subdiv(boxCage(k.cage), { detail: [FOLD], on: k.cage({ box: { size: [1, 1, 1] } }) })],
  ])("options the build would refuse throw here too: %s", (_n, build) => {
    expect(probe(build)).toMatchObject({ trusted: false, threw: true, strokesRefused: true, cages: [] });
  });

  test("only refused strokes say so: cage code that throws, and a sound call, do not", () => {
    const threw = probe((k) => { const c = boxCage(k.cage); c.move("no such face", [0, 0, 1]); return k.subdiv(c, { detail: [FOLD] }); });
    expect(threw).toMatchObject({ trusted: false, threw: true });
    expect(threw).not.toHaveProperty("strokesRefused");
    expect(probe((k) => k.subdiv(boxCage(k.cage), { detail: [FOLD] }))).not.toHaveProperty("strokesRefused");
  });
});

describe("a call with no strokes keeps the entry it had", () => {
  // The hashes, spelled out: what the probe gave before k.subdiv took options.
  const snapshot = boxCage(createCage).snapshot();
  test.each([
    ["no options", undefined], ["null", null], ["{}", {}], ["an empty detail", { detail: [] }],
  ])("%s", (_n, options) => {
    const e = probe((k) => k.subdiv(boxCage(k.cage), options));
    expect(e.cages).toEqual([snapshot]);
    expect(Object.keys(e.cages[0])).toEqual(Object.keys(snapshot));
    expect(e.baseHash).toBe(h("subdiv", snapshot));
    expect(e.shapeHash).toBe(h("subdiv", topologyKey(snapshot)));
  });
});

// A slider that only changes a stroke. Every reader of the probe must see a build that changes.
const strokePart = ({ stroked = true } = {}) => ({
  meta: { title: "Stroked", backend: "manifold" },
  defaults: { depth: 0.5, slide: 0 },
  views: { v: { label: "V" } },
  parameters: [{ id: "a", title: "A", controls: [
    { key: "depth", type: "slider", min: 0, max: 1, step: 0.1 },
    { key: "slide", type: "slider", min: 0, max: 10, step: 1 },
  ] }],
  handles: {
    fold: { point: () => [0, 0, 10], drag: "point", params: ["depth"] },
    moved: { point: () => [0, 0, 10], drag: "point", params: ["slide"] },
  },
  parts: {
    body: {
      views: ["v"],
      build: (k, p) => (stroked ? k.subdiv(boxCage(k.cage), { detail: [{ ...FOLD, depth: p.depth }] }) : k.subdiv(boxCage(k.cage))),
      place: (s, { p }) => s.translate([p.slide, 0, 0]),
    },
    post: { views: ["v"], build: (k) => k.box({ min: [30, 0, 0], max: [40, 10, 10] }) },
  },
});

describe("a parameter that changes one stroke's depth, to what else compares builds", () => {
  const part = strokePart(), params = part.defaults;

  test("a cached preview hides its handle and keeps the one that only places", () => {
    const { shown, hidden } = previewHandles(part, "v", params, ["body", "post"]);
    expect(shown).toEqual(["moved"]);
    expect(Object.keys(hidden)).toEqual(["fold"]);
  });

  test("a preview file written before the body had strokes is not re-posed: its ties are the smooth body's", () => {
    const { cages: [snapshot] } = probePoses(strokePart({ stroked: false }), "v", params, { scope: "build" }).get("body");
    const mesh = { name: "body", positions: new Float32Array(9), normals: new Float32Array(9),
      ties: { key: topologyKey(snapshot), level: 1, tri: new Uint32Array(3), w: new Float32Array(6), step: 0.01, pose: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] } };
    expect(createPreviewCages(strokePart({ stroked: false }), "v", params, [mesh]).names()).toEqual(["body"]);
    expect(createPreviewCages(part, "v", params, [mesh]).names()).toEqual([]);
    const { shown } = previewHandles(part, "v", params, ["body", "post"], { cageKeys: new Map([["body", mesh.ties.key]]) });
    expect(shown).toEqual(["moved"]);
  });

  // `slide` moves the body and, in `deepening`, one stroke's depth with it.
  const deepening = { ...part, parts: { ...part.parts, body: { ...part.parts.body,
    build: (k, p) => k.subdiv(boxCage(k.cage), { detail: [{ ...FOLD, depth: 0.5 + p.slide / 50 }] }) } } };
  const slide = { kind: "param", param: "slide", range: [0, 10] };

  test("a sweep rebuilds the body at each step", () => {
    const scan = (of) => scanMotion(of, "v", motionOf(of, "v", params, slide));
    expect(scan(part)).toMatchObject({ moving: ["body"], rebuild: [] });
    expect(scan(deepening)).toMatchObject({ moving: [], rebuild: ["body"] });
  });

  test("motion coverage does not call it a motion that only places", () => {
    expect(motionParams(part, "v", params).map((m) => m.param)).toEqual(["slide"]);
    expect(motionParams(deepening, "v", params)).toEqual([]);
  });

  test("a preview does not bake an animation of it", () => {
    const animated = (of) => ({ ...of, views: { v: { label: "V", animations: { go: { label: "Go", autoplay: true, duration: 1, tracks: { slide: [[0, 0], [1, 10]] } } } } } });
    const bake = (of) => samplePreviewAnimation(animated(of), "v", {}, { buildReads: () => new Set(["slide"]) });
    expect(bake(part)?.anim.name).toBe("go");
    expect(bake(deepening)).toBeNull();
  });
});
