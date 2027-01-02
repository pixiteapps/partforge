// The native surface detail (native/implicit_detail.cpp, ip_detail) must produce
// the SAME BYTES as detail.js's applySurfaceDetail: positions, indices, vertLeaf
// and normals — refinement rounds, midpoint projection, the zero-normal fallback
// and the displacement by every entry kind (creases, noise, planar / cylindrical /
// triplanar textures, expr heights run as programs).
import { afterEach, describe, expect, test } from "vitest";
import { core, setCoreForTesting } from "../src/framework/core/core.js";
import { lowerSpec } from "../src/framework/geometry/implicit/ir.js";
import { planLeaves, evaluateLeaves } from "../src/framework/geometry/implicit/sparse.js";
import { meshStore } from "../src/framework/geometry/implicit/mesher.js";
import { cleanupMesh, CLEANUP, PREVIEW_CLEANUP } from "../src/framework/geometry/implicit/cleanup.js";
import { callProgram, emitExprProgram } from "../src/framework/geometry/implicit/program.js";
import { applySurfaceDetail, flattenDetail } from "../src/framework/geometry/implicit/detail.js";
import { handSpec, vaseSpec } from "./fixtures/implicit-trees.js";
import { sessionFor } from "./fixtures/implicit-native-cases.js";
import { compileImplicit } from "../src/framework/geometry/implicit/index.js";
import { meshStoreOwners } from "../src/framework/geometry/implicit/mesher-owners.js";
import { cutCreases, untangle } from "../src/framework/geometry/implicit/crease.js";
import { triangleOwners } from "../src/framework/geometry/implicit/result.js";
import { SEAM_CASES, capsulePress } from "./fixtures/implicit-seam-cases.js";

afterEach(() => setCoreForTesting(undefined));

const bytes = (a) => Buffer.from(a.buffer, a.byteOffset, a.byteLength);
function same(name, nat, js) {
  expect(nat.constructor).toBe(js.constructor);
  if (nat.length !== js.length) throw new Error(`${name}: native length ${nat.length} vs JS ${js.length}`);
  if (Buffer.compare(bytes(nat), bytes(js)) !== 0) {
    const k = js.findIndex((v, i) => !Object.is(v, nat[i]));
    throw new Error(`${name}[${k}]: native ${nat[k]} vs JS ${js[k]}`);
  }
}

const white = () => new Map([["w", { digest: "w1", width: 4, height: 4, data: new Uint16Array(16).fill(65535) }]]);
// A ramp with a dark spot, so a texture read is not constant.
const ramp = () => {
  const W = 16, H = 12, data = new Uint16Array(W * H);
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) data[j * W + i] = (i * 4000 + j * 1500 + ((i - 7) * (i - 7) + (j - 5) * (j - 5) < 9 ? 0 : 3000)) % 65536;
  return new Map([["r", { digest: "r1", width: W, height: H, data }]]);
};

const handNoise = () => {
  const h = handSpec();
  return { ...h, detail: [...h.detail, { kind: "noise", amplitude: 0.08, wavelength: 1.1 }] };
};
const vase = vaseSpec();

// Long enough to join the formula table, so the core runs it compiled.
const bumps = (n) => `float h = -9.0; ${Array.from({ length: n }, (_, i) => `h = smax(h, 1.1 - length(p - vec3(${(5 * Math.cos(i * 2.4)).toFixed(3)}, ${(5 * Math.sin(i * 2.4)).toFixed(3)}, ${((i / n) * 8 - 4).toFixed(3)})) * r, 0.1);`).join(" ")} return 0.3 * max(h, 0.0);`;

const CASES = [
  // The hand's creases reach the skin (radius = the joint's finger radius + 6·s): they
  // refine the dorsal band of each PIP/DIP joint and move its vertices.
  { name: "hand with creases", spec: handSpec(), images: new Map(), edges: [1.5, 0.8] },
  { name: "hand with creases and noise", spec: handNoise(), images: new Map(), edges: [0.8] },   // ~10 s CPU per edge
  { name: "vase (cylindrical texture)", spec: vase.spec, images: vase.images, edges: [1.0, 0.5] },
  { name: "box with creases", images: new Map(), edges: [1.0],
    spec: { root: { kind: "box", size: [20, 20, 6], round: 2 },
      detail: [{ kind: "creases", amplitude: 0.3, wavelength: 1.2, axis: "x", at: [0, 0, 3], radius: 4, side: [0, 0, 1] }] } },
  { name: "texture emboss (planar)", images: white(), edges: [1.0], refines: false,   // texel target 2.5 mm > the edge
    spec: { root: { kind: "box", size: [10, 10, 4] }, detail: [{ kind: "texture", image: "w", amplitude: 0.5, size: [10, 10], side: [0, 0, 1] }] } },
  { name: "planar and triplanar textures from a ramp", images: ramp(), edges: [1.0],
    spec: { root: { kind: "box", size: [12, 10, 8], round: 1.5 }, detail: [
      { kind: "texture", image: "r", amplitude: 0.3, size: [12, 10], projection: "triplanar" },
      { kind: "texture", image: "r", amplitude: -0.2, size: [8, 6], axis: "x", at: [6, 0, 0], radius: 5 },
    ] } },
  { name: "expr detail with a texture", images: ramp(), edges: [1.0],
    spec: { root: { kind: "sphere", r: 5 }, detail: [
      { kind: "expr", height: "return 0.3 * texture(t, p.xy * 0.1 + vec2(0.5, 0.5)) - 0.05 * sin(p.z * 2.0);", textures: { t: { image: "r" } }, wavelength: 1.5, side: [0, 0, 1] },
      { kind: "expr", height: "return sqrt(-1.0 - p.x * p.x);", radius: 3, at: [0, 0, -5] },
    ] } },
  // Entries of every sort in one sum: a long formula, one that reads NaN on part of the surface, a short one
  // limited to a ball and a side, and a crease between them (the order of the sum is the JS's).
  { name: "long and short expr details between other kinds", images: new Map(), edges: [1.0, 0.5],
    spec: { root: { kind: "sphere", r: 5 }, detail: [
      { kind: "expr", height: bumps(20), uniforms: { r: 0.8 }, wavelength: 1.5 },
      { kind: "creases", amplitude: 0.1, wavelength: 1.5, axis: "y", side: [0, 0, 1] },
      { kind: "expr", height: `${bumps(9).replace("return", "float g = ")} return g * sqrt(p.x);`, uniforms: { r: 0.5 }, at: [1, 0, 2], radius: 4 },
      { kind: "expr", height: "return 0.05 * sin(p.x * 3.0);", side: [1, 0, 0] },
    ] } },
];

describe("native surface detail", () => {
  for (const { name, spec, images, edges, refines = true } of CASES) {
    for (const edge of edges) {
      test(`${name} at ${edge} mm: applySurfaceDetail's positions, indices, vertLeaf and normals`, () => {
        const compiled = lowerSpec(spec, { images });
        expect(compiled.detail.length).toBeGreaterThan(0);
        const plan = planLeaves(compiled, edge);
        const store = evaluateLeaves(plan);
        const cleaned = cleanupMesh(store, meshStore(store));
        const js = applySurfaceDetail(store, cleaned, compiled);
        expect(js.indices.length > cleaned.indices.length).toBe(refines);
        // ...and displaces: some original vertex (they keep their indices) moved.
        expect(cleaned.positions.some((v, i) => v !== js.positions[i])).toBe(true);
        const s = sessionFor(plan);
        try {
          s.sample(plan, { readBack: false });
          s.mesh();
          s.cleanup(CLEANUP, { readBack: false });
          const nat = s.detail(flattenDetail(compiled));
          same("positions", nat.positions, js.positions);
          same("indices", nat.indices, js.indices);
          same("vertLeaf", nat.vertLeaf, js.vertLeaf);
          same("normals", nat.normals, js.normals);
        } finally { s.destroy(); }
      }, 300_000);
    }
  }

  test("zero normals: skipped by the displacement, and midpoints projected without a gradient take their endpoints' normals", () => {
    // Inside the sphere the field is flat (-0.5), so a mesh loaded there projects no
    // midpoint: every one falls back to its endpoints' normalized sum (or stays zero).
    const images = ramp();
    const compiled = lowerSpec({ root: { kind: "expr", box: [[-6, -6, -6], [6, 6, 6]], sdf: "return max(length(p) - 4.0, -0.5);" }, detail: [
      { kind: "noise", amplitude: 0.1, wavelength: 1.2 },
      { kind: "texture", image: "r", amplitude: 0.2, size: [6, 6], projection: "triplanar" },
      { kind: "creases", amplitude: 0.1, wavelength: 1.5, axis: "y", side: [0, 0, 1] },
    ] }, { images });
    const plan = planLeaves(compiled, 1);
    const store = evaluateLeaves(plan);
    const cleaned = cleanupMesh(store, meshStore(store));
    const positions = cleaned.positions.map((v) => v * 0.5), normals = Float64Array.from(cleaned.normals);
    for (let v = 0; v < normals.length / 3; v += 5) normals[3 * v] = normals[3 * v + 1] = normals[3 * v + 2] = 0;
    const mesh = { positions, indices: cleaned.indices, vertLeaf: cleaned.vertLeaf, normals };
    const js = applySurfaceDetail(store, mesh, compiled);
    expect(js.indices.length).toBeGreaterThan(cleaned.indices.length);
    expect(js.positions.every(Number.isFinite)).toBe(true);
    const s = sessionFor(plan);
    try {
      s.sample(plan, { readBack: false });
      s.loadMesh(mesh);
      same("normals loaded", s.normals(), normals);
      const nat = s.detail(flattenDetail(compiled));
      same("positions", nat.positions, js.positions);
      same("indices", nat.indices, js.indices);
      same("vertLeaf", nat.vertLeaf, js.vertLeaf);
      same("normals", nat.normals, js.normals);
    } finally { s.destroy(); }
  });

  test("a long detail formula is a call into the tree's table, and compiled or not it moves the surface the same", () => {
    const { spec } = CASES.at(-1), compiled = lowerSpec(spec, { images: new Map() });
    expect(compiled.textures.formulas).toHaveLength(2);
    const { programs } = flattenDetail(compiled);
    expect([...programs[0]]).toEqual([...callProgram(0)]);
    expect([...programs[1]]).toEqual([...callProgram(1)]);
    expect(programs[2]).toHaveLength(emitExprProgram(compiled.detail[3].height).length);
    const run = () => {
      const plan = planLeaves(compiled, 0.5), s = sessionFor(plan);
      try {
        s.sample(plan, { readBack: false }); s.mesh({ readBack: false }); s.cleanup(CLEANUP, { readBack: false });
        return s.detail(flattenDetail(compiled));
      } finally { s.destroy(); }
    };
    const fast = run();
    globalThis.PARTFORGE_FORMULA_JIT = false;
    try { same("positions", run().positions, fast.positions); } finally { delete globalThis.PARTFORGE_FORMULA_JIT; }
  });

  test("a flat's expr programs join the session once, however often it is applied", () => {
    const compiled = lowerSpec({ root: { kind: "sphere", r: 5 }, detail: [
      { kind: "expr", height: "return 0.1 * sin(p.x * 3.0);" }, { kind: "expr", height: "return 0.05 * cos(p.y * 2.0);" },
    ] }, { images: new Map() });
    const plan = planLeaves(compiled, 1);
    const flat = flattenDetail(compiled);
    expect(flat.programs).toHaveLength(2);
    const s = sessionFor(plan);
    try {
      s.sample(plan, { readBack: false });
      s.mesh({ readBack: false });
      s.cleanup(CLEANUP, { readBack: false });
      s.detail(flat, { readBack: false });
      s.detail(flat, { readBack: false });
      // The next program index: the plan's, then the flat's two — added once.
      expect(s.addProgram(plan.programs[0])).toBe(plan.programs.length + 2);
    } finally { s.destroy(); }
  });

  test("refusals: no mesh, no normals, a bad texture slot or program; the instance is not poisoned", () => {
    const compiled = lowerSpec(CASES[4].spec, { images: CASES[4].images });
    const plan = planLeaves(compiled, 1);
    const flat = flattenDetail(compiled);
    const s = sessionFor(plan);
    try {
      expect(() => s.detail(flat)).toThrow(/refused/);   // nothing meshed
      s.sample(plan, { readBack: false });
      s.mesh();
      expect(() => s.detail(flat)).toThrow(/refused/);   // meshed, but no normals yet
      s.cleanup(CLEANUP, { readBack: false });
      const badSlot = Float64Array.from(flat.entries);
      badSlot[22] = 7;
      expect(() => s.detail({ entries: badSlot, programs: [] })).toThrow(/refused/);
      const badProg = Float64Array.from(flat.entries);
      badProg[0] = 4; badProg[27] = 0;
      expect(() => s.detail({ entries: badProg, programs: [] })).toThrow(/refused/);
      expect(() => s.detail({ entries: new Float64Array(5), programs: [] })).toThrow(/28/);
    } finally { s.destroy(); }
    expect(core().poisoned).toBe(false);
  });
});

// An owner mesh's detail (detail.js on the owner path): owner/held/pinned/crease carried through
// refinement, held midpoints projected onto their share, and the seam fade (seamFade) before the
// displacement — then each triangle's owner (result.js's triangleOwners). The same bytes.
const pressNoise = (gap) => ({ ...capsulePress({ overlap: 1.2, gap }), detail: [{ kind: "noise", amplitude: 0.08, wavelength: 1.1 }] });
const OWNER_DETAIL_CASES = [
  { name: "press gap 0 with noise", spec: pressNoise(0) },
  { name: "press gap 0.2 with noise", spec: pressNoise(0.2) },
  ...SEAM_CASES.filter((c) => /^hand fist/.test(c.name)),
];

describe("native owner detail and triangle owners", () => {
  for (const { name, spec } of OWNER_DETAIL_CASES) {
    for (const edge of [1.5, 0.6]) {
      test(`${name} at ${edge} mm: applySurfaceDetail's bytes, owner fields and triangle owners`, () => {
        const compiled = compileImplicit(spec);
        expect(compiled.detail.length).toBeGreaterThan(0);
        const node = compiled.ir.nodes[compiled.ownerRoot];
        const plan = planLeaves(compiled, edge);
        const store = evaluateLeaves(plan);
        const opts = edge === 1.5 ? PREVIEW_CLEANUP : CLEANUP;
        const done = untangle(store, cutCreases(store, cleanupMesh(store, meshStoreOwners(store, { gap: node.gap }), opts), node.attWorld));
        const js = applySurfaceDetail(store, done, compiled);
        expect(js.indices.length).toBeGreaterThan(done.indices.length);
        const s = sessionFor(plan);
        try {
          s.setContact(node);
          s.sample(plan, { readBack: false });
          s.meshOwners({ readBack: false });
          s.cleanup(opts, { readBack: false });
          s.crease({ readBack: false });
          s.untangle({ readBack: false });
          const nat = s.detail(flattenDetail(compiled));
          for (const k of ["positions", "indices", "vertLeaf", "normals", "vertOwner", "ownerHeld", "pinned", "crease"]) same(k, nat[k], js[k]);
          same("triOwner", s.triOwners(), triangleOwners(js));
        } finally { s.destroy(); }
      }, 300_000);
    }
  }
});
