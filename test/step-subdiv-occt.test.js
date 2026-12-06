// A STEP export of k.subdiv sub-parts on the OCCT worker
// (docs/superpowers/specs/2026-12-06-subdiv-step-brep-design.md): each name in `exact` is
// built as an exact B-rep solid, and falls back to the tessellated solid of its mesh (with
// a note saying why) when the build throws, the solid is not closed and valid, or its
// volume is off the mesh's. OCCT boots alone in this file: the meshes are the Manifold
// worker's, written once by scripts/make-subdiv-step-fixtures.mjs.
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { bootOcctKernel } from "../src/testing.js";
import { handle } from "../src/framework/jobs.js";
import { readStep, refsOf, reachable } from "./helpers/step-reader.js";
import { skin, small, opsAfter, starCut, creased, mixed, whale } from "./fixtures/subdiv-step-parts.js";

let k;
beforeAll(async () => { k = await bootOcctKernel(); }, 120000);

const FIXTURE = JSON.parse(readFileSync(new URL("./fixtures/subdiv-step-meshes.json", import.meta.url), "utf8"));
const meshesOf = (key, scale = 1) => Object.fromEntries(Object.entries(FIXTURE[key]).map(([name, m]) =>
  [name, { positions: Float32Array.from(m.positions, (x) => x * scale), indices: Uint32Array.from(m.indices) }]));

const decode = (bytes) => new TextDecoder().decode(bytes);

async function exportStep(part, msg, kernel = k) {
  const posts = [];
  await handle(kernel, part, { type: "export-step", params: {}, jobId: 1, ...msg }, (m) => posts.push(m));
  const dl = posts.find((m) => m.type === "download");
  expect(dl, JSON.stringify(posts.find((m) => m.type === "error"))).toBeTruthy();
  return { dl, text: decode(dl.data), es: readStep(decode(dl.data)) };
}
// product name → { type: its shape representation's type, rep: its id }
const products = (es) => {
  const out = {};
  for (const [, sdr] of [...es].filter(([, e]) => e.type === "SHAPE_DEFINITION_REPRESENTATION")) {
    const [pds, rep] = refsOf(sdr.body);
    const pd = refsOf(es.get(pds).body)[0];
    const pdf = refsOf(es.get(pd).body)[0];
    const prod = refsOf(es.get(pdf).body)[0];
    out[es.get(prod).body.match(/^PRODUCT\('([^']*)'/)[1]] = { type: es.get(rep).type, rep };
  }
  return out;
};
const productTypes = (es) => Object.fromEntries(Object.entries(products(es)).map(([n, p]) => [n, p.type]));
const numbersOf = (body) => body.match(/-?\d+(?:\.\d*)?(?:E[-+]?\d+)?/g).map(Number);
// The box of a product's geometry: a B-rep's surface control points (which hold the
// surface inside their hull) or a tessellated solid's coordinates.
function boxOf(es, rep) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  const add = (x, y, z) => [x, y, z].forEach((v, a) => { min[a] = Math.min(min[a], v); max[a] = Math.max(max[a], v); });
  const ids = reachable(es, rep);
  for (const id of ids) {
    const e = es.get(id);
    if (e.type === "COORDINATES_LIST") {
      const c = numbersOf(e.body.slice(e.body.indexOf("((")));
      for (let i = 0; i < c.length; i += 3) add(c[i], c[i + 1], c[i + 2]);
    } else if (e.type === "B_SPLINE_SURFACE_WITH_KNOTS") {
      for (const pt of reachable(es, id)) {
        const p = es.get(pt);
        if (p.type === "CARTESIAN_POINT") add(...numbersOf(p.body.slice(p.body.indexOf("("))).slice(-3));
      }
    }
  }
  return { min, max };
}
const overlap = (a, b) => [0, 1, 2].every((i) => a.min[i] < b.max[i] && b.min[i] < a.max[i]);

describe("export-step with exact subdivision sub-parts", () => {
  it("writes a k.subdiv sub-part as an exact B-rep solid, with no notes", async () => {
    const { dl, text, es } = await exportStep(skin(), { view: "all", meshes: meshesOf("skin"), exact: ["skin"] });
    expect(productTypes(es)).toEqual({ skin: "ADVANCED_BREP_SHAPE_REPRESENTATION" });
    expect(text).toContain("B_SPLINE_SURFACE_WITH_KNOTS");
    expect(text).not.toContain("TESSELLATED_SOLID");
    expect("notes" in dl).toBe(false);
  }, 60000);

  it("an ordinary boolean after k.subdiv stays exact", async () => {
    const { dl, text, es } = await exportStep(opsAfter(), { view: "all", meshes: meshesOf("opsAfter"), exact: ["skin"] });
    expect(productTypes(es)).toEqual({ skin: "ADVANCED_BREP_SHAPE_REPRESENTATION" });
    expect(text).toContain("CYLINDRICAL_SURFACE");
    expect("notes" in dl).toBe(false);
  }, 60000);

  it("falls back to the mesh when OCCT skips a fillet on the exact body, saying so", async () => {
    const part = opsAfter();
    const build = part.parts.skin.build;
    part.parts.skin.build = (kk) => build(kk).fillet(0.3, { near: [3, 0, 5.8] });
    const { dl, es } = await exportStep(part, { view: "all", meshes: meshesOf("opsAfter"), exact: ["skin"] });
    expect(productTypes(es)).toEqual({ skin: "TESSELLATED_SHAPE_REPRESENTATION" });
    expect(dl.notes).toHaveLength(1);
    expect(dl.notes[0]).toMatchObject({ part: "skin", kind: "tessellated" });
    expect(dl.notes[0].message).toMatch(/^Skin was written as a mesh: .*feature skipped/);
  }, 60000);

  it("a heap trap during the exact build is an error, not a note", async () => {
    const part = skin();
    part.parts.skin.build = (kk) => { kk.subdiv(kk.cage({ box: { size: [20, 20, 20] } })); throw new WebAssembly.RuntimeError("memory access out of bounds"); };
    const posts = [];
    await handle(k, part, { type: "export-step", params: {}, jobId: 1, view: "all", meshes: meshesOf("skin"), exact: ["skin"] }, (m) => posts.push(m));
    expect(posts.find((m) => m.type === "download")).toBeUndefined();
    expect(posts.find((m) => m.type === "error")?.message).toMatch(/memory access out of bounds/);
  }, 60000);

  it("a cut through a star point is exact, or one tessellated note", async () => {
    const { dl, text, es } = await exportStep(starCut(), { view: "all", meshes: meshesOf("starCut"), exact: ["skin"] });
    const notes = dl.notes ?? [];
    expect(notes.length).toBeLessThanOrEqual(1);
    expect(products(es).skin).toBeTruthy();
    if (notes.length) expect(notes[0]).toMatchObject({ part: "skin", kind: "tessellated" });
    else {
      expect(productTypes(es).skin).toBe("ADVANCED_BREP_SHAPE_REPRESENTATION");
      expect(text).toContain("CYLINDRICAL_SURFACE");
    }
  }, 60000);

  it("falls back to the mesh when the build throws, saying so", async () => {
    const { dl, text, es } = await exportStep(skin({ fail: true }), { view: "all", meshes: meshesOf("skin"), exact: ["skin"] });
    expect(text).toContain("TESSELLATED_SOLID");
    expect(productTypes(es)).toEqual({ skin: "TESSELLATED_SHAPE_REPRESENTATION" });
    expect(dl.notes).toEqual([{ part: "skin", kind: "tessellated", message: "Skin was written as a mesh: boom" }]);
  }, 60000);

  it("strips the leading subdiv: from a thrown message", async () => {
    const part = skin();
    part.parts.skin.build = (kk) => { kk.subdiv(kk.cage({ box: { size: [20, 20, 20] } })); throw new Error("subdiv: exact STEP could not sew the surface (2 open edges)"); };
    const { dl } = await exportStep(part, { view: "all", meshes: meshesOf("skin"), exact: ["skin"] });
    expect(dl.notes).toEqual([{ part: "skin", kind: "tessellated", message: "Skin was written as a mesh: exact STEP could not sew the surface (2 open edges)" }]);
  }, 60000);

  it("a thrown value that is not an Error falls back with the kernel's description of it", async () => {
    const part = skin();
    part.parts.skin.build = (kk) => { kk.subdiv(kk.cage({ box: { size: [20, 20, 20] } })); throw 42; };
    const { dl } = await exportStep(part, { view: "all", meshes: meshesOf("skin"), exact: ["skin"] });
    expect(dl.notes).toHaveLength(1);
    expect(dl.notes[0]).toMatchObject({ part: "skin", kind: "tessellated" });
    expect(dl.notes[0].message).toMatch(/^Skin was written as a mesh: the geometry kernel raised an internal error it could not describe \(/);
  }, 60000);

  it("falls back when the solid is not closed and valid", async () => {
    const judged = { ...k, _solidProblem: () => "not closed" };
    const { dl, es } = await exportStep(skin(), { view: "all", meshes: meshesOf("skin"), exact: ["skin"] }, judged);
    expect(productTypes(es)).toEqual({ skin: "TESSELLATED_SHAPE_REPRESENTATION" });
    expect(dl.notes).toEqual([{ part: "skin", kind: "tessellated", message: "Skin was written as a mesh: not closed" }]);
  }, 60000);

  it("falls back when the solid's volume is off the mesh's", async () => {
    const { dl, es } = await exportStep(skin(), { view: "all", meshes: meshesOf("skin", 1.1), exact: ["skin"] });
    expect(productTypes(es)).toEqual({ skin: "TESSELLATED_SHAPE_REPRESENTATION" });
    expect(dl.notes).toHaveLength(1);
    expect(dl.notes[0]).toMatchObject({ part: "skin", kind: "tessellated" });
    expect(dl.notes[0].message).toMatch(/^Skin was written as a mesh: its volume is \d+\.\d% off the mesh's$/);
  }, 60000);

  it("mixes an exact piece and a fallen-back one, laid out apart on the bed", async () => {
    const { dl, es } = await exportStep(mixed({ fail: true }), { view: "bed", meshes: meshesOf("mixed"), exact: ["left", "right"] });
    const ps = products(es);
    expect(productTypes(es)).toEqual({ left: "ADVANCED_BREP_SHAPE_REPRESENTATION", right: "TESSELLATED_SHAPE_REPRESENTATION" });
    expect(dl.notes).toEqual([{ part: "right", kind: "tessellated", message: "Right was written as a mesh: boom" }]);
    const a = boxOf(es, ps.left.rep), b = boxOf(es, ps.right.rep);
    expect(Number.isFinite(a.min[0]) && Number.isFinite(b.min[0])).toBe(true);
    expect(overlap(a, b), `${JSON.stringify(a)} vs ${JSON.stringify(b)}`).toBe(false);
  }, 60000);

  it("leaves a k.implicit sub-part that is not in exact as a tessellated solid, with no note", async () => {
    const part = skin();
    part.parts.grip = { views: ["all"], build: (kk) => kk.implicit({ root: { kind: "sphere", r: 5 } }) };
    const tet = { positions: Float32Array.of(0, 0, 0, 10, 0, 0, 0, 10, 0, 0, 0, 10), indices: Uint32Array.of(0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3) };
    const { dl, es } = await exportStep(part, { view: "all", meshes: { ...meshesOf("skin"), grip: tet }, exact: ["skin"] });
    expect(productTypes(es)).toEqual({ skin: "ADVANCED_BREP_SHAPE_REPRESENTATION", grip: "TESSELLATED_SHAPE_REPRESENTATION" });
    expect("notes" in dl).toBe(false);
  }, 60000);

  it("an exact surface short of the STEP tolerance is written exactly, with a tolerance note", async () => {
    const { dl, es } = await exportStep(creased(), { view: "all", meshes: meshesOf("creased"), exact: ["skin"] });
    expect(productTypes(es)).toEqual({ skin: "ADVANCED_BREP_SHAPE_REPRESENTATION" });
    expect(dl.notes).toHaveLength(1);
    expect(dl.notes[0]).toMatchObject({ part: "skin", kind: "tolerance" });
    // The measured distance and angle, then the limits a STEP file asks for.
    const m = dl.notes[0].message.match(/^Skin: the exact surface is within ([\d.]+) mm and ([\d.]+)° of smooth, not the 0\.05 mm and 1° a STEP file asks for — (.*)$/);
    expect(m, dl.notes[0].message).toBeTruthy();
    expect(Number(m[1])).toBeLessThanOrEqual(0.05);
    expect(Number(m[2])).toBeGreaterThan(1);
    // A tangent miss on a creased cage: the crease runs through valence-5 points.
    expect(m[3]).toBe("move the crease off points where three, or five or more, faces meet");
  }, 60000);

  it("a sub-part calling k.subdiv twice on cages that miss alike gets one tolerance note", async () => {
    const part = creased();
    const build = part.parts.skin.build;
    part.parts.skin.build = (kk) => { build(kk); return build(kk); };
    const { dl } = await exportStep(part, { view: "all", meshes: meshesOf("creased"), exact: ["skin"] });
    expect(dl.notes).toHaveLength(1);
    expect(dl.notes[0]).toMatchObject({ part: "skin", kind: "tolerance" });
  }, 60000);

  it("turns the switch off after an attempt that threw", async () => {
    await exportStep(skin({ fail: true }), { view: "all", meshes: meshesOf("skin"), exact: ["skin"] });
    expect(() => k.subdiv(k.cage({ box: { size: [20, 20, 20] } }))).toThrow(/^subdiv: OCCT cannot build/);
  }, 60000);

  it("a kernel without the switch writes every exact name as its mesh, with no note", async () => {
    const plain = { ...k, _exactSubdiv: undefined };
    const { dl, es } = await exportStep(skin(), { view: "all", meshes: meshesOf("skin"), exact: ["skin"] }, plain);
    expect(productTypes(es)).toEqual({ skin: "TESSELLATED_SHAPE_REPRESENTATION" });
    expect("notes" in dl).toBe(false);
  }, 60000);

  it("a small body whose print mesh runs short of it by its tolerance stays exact", async () => {
    const { dl, es } = await exportStep(small(), { view: "all", meshes: meshesOf("small"), exact: ["skin"] });
    expect(productTypes(es)).toEqual({ skin: "ADVANCED_BREP_SHAPE_REPRESENTATION" });
    expect("notes" in dl).toBe(false);
  }, 60000);

  it("a small body still falls back when its volume is clearly wrong", async () => {
    const { dl, es } = await exportStep(small(), { view: "all", meshes: meshesOf("small", 1.1), exact: ["skin"] });
    expect(productTypes(es)).toEqual({ skin: "TESSELLATED_SHAPE_REPRESENTATION" });
    expect(dl.notes).toHaveLength(1);
    expect(dl.notes[0].message).toMatch(/^Skin was written as a mesh: its volume is \d+\.\d% off the mesh's$/);
  }, 60000);

  it("the whale exports exactly, with no notes", async () => {
    const { dl, es } = await exportStep(whale, { view: "whale", meshes: meshesOf("whale"), exact: ["whale"] });
    expect(productTypes(es)).toEqual({ whale: "ADVANCED_BREP_SHAPE_REPRESENTATION" });
    expect("notes" in dl).toBe(false);
  }, 120000);
});

describe("export-kit with exact subdivision sub-parts", () => {
  const kit = async (part) => {
    const posts = [];
    await handle(k, part, { type: "export-kit", jobId: 1, view: "all", params: {}, name: "Skin", quality: "print",
      sections: { "3d": { parts: ["skin"], options: { format: "step" } } }, meshes: meshesOf("skin"), exact: ["skin"] }, (m) => posts.push(m));
    expect(posts.find((m) => m.type === "error")?.message).toBeUndefined();
    return posts.find((m) => m.type === "kit");
  };

  it("carries the notes of a fallen-back piece on the kit message", async () => {
    const msg = await kit(skin({ fail: true }));
    expect(msg.notes).toEqual([{ part: "skin", kind: "tessellated", message: "Skin was written as a mesh: boom" }]);
    expect(decode(msg.entries.find((e) => e.kind === "model-step").data)).toContain("TESSELLATED_SOLID");
  }, 60000);

  it("leaves notes off when the piece is exact", async () => {
    const msg = await kit(skin());
    expect("notes" in msg).toBe(false);
    expect(decode(msg.entries.find((e) => e.kind === "model-step").data)).toContain("B_SPLINE_SURFACE_WITH_KNOTS");
  }, 60000);
});
