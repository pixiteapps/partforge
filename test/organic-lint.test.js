// The organic domain's lint rules (src/framework/domains/organic/lint.js): geometry-free
// checks over the k.implicit / k.implicitFrames specs the validating probe records. An
// error is only ever something the build would also throw; the rest are warnings or notes.
import { expect, test } from "vitest";
import { lintPart } from "../src/lint.js";
import { limb } from "../src/framework/domains/kinematics/index.js";

const all = (r) => [...r.errors, ...r.warnings, ...r.notes];
const of = (r, rule) => all(r).filter((f) => f.rule === rule);

const partWith = (build, extra = {}) => ({
  meta: { title: "T" },
  defaults: {},
  parts: { body: { views: ["main"], build } },
  views: { main: { label: "Main" } },
  ...extra,
});
const implicitPart = (spec, extra) => partWith((k) => k.implicit(spec), extra);

// --- implicit-spec-invalid --------------------------------------------------

test("implicit-spec-invalid: an unknown node kind is an error with the engine's message", () => {
  const [f, ...rest] = of(lintPart(implicitPart({ root: { kind: "spher", r: 5 } })), "implicit-spec-invalid");
  expect(rest).toEqual([]);
  expect(f.severity).toBe("error");
  expect(f.message).toMatch(/unknown kind/);
  expect(f.path).toBe("parts");
});

test("implicit-spec-invalid: a frame cycle, a bad formula and a nested contact are errors", () => {
  const cycle = { frames: { a: { parent: "b" }, b: { parent: "a" } }, root: { kind: "sphere", r: 5, frame: "a" } };
  const formula = { root: { kind: "expr", sdf: "lenght(p) - 5", box: [[-6, -6, -6], [6, 6, 6]] } };
  const nested = { root: { kind: "union", children: [
    { kind: "contact", children: [{ kind: "sphere", r: 5, label: "a" }, { kind: "sphere", r: 5, at: [8, 0, 0], label: "b" }] },
  ] } };
  for (const spec of [cycle, formula, nested]) {
    expect(of(lintPart(implicitPart(spec)), "implicit-spec-invalid").map((f) => f.severity), JSON.stringify(spec)).toEqual(["error"]);
  }
});

test("implicit-spec-invalid: a valid spec and a valid k.implicitFrames call are quiet", () => {
  expect(of(lintPart(implicitPart({ root: { kind: "sphere", r: 5 } })), "implicit-spec-invalid")).toEqual([]);
  const frames = partWith((k) => { k.implicitFrames({ root: { kind: "sphere", r: 5 } }); return k.box({ size: [1, 1, 1] }); });
  expect(of(lintPart(frames), "implicit-spec-invalid")).toEqual([]);
  const badFrames = partWith((k) => { k.implicitFrames({ root: { kind: "spher", r: 5 } }); return k.box({ size: [1, 1, 1] }); });
  expect(of(lintPart(badFrames), "implicit-spec-invalid")).toHaveLength(1);
});

test("implicit-spec-invalid: texture names are checked against a static images object only", () => {
  const textured = (image) => ({
    root: { kind: "sphere", r: 10 },
    detail: [{ kind: "texture", image, amplitude: 0.4, size: [10, 10] }],
  });
  const skin = { skin: new URL("file:///skin.png") };
  expect(of(lintPart(implicitPart(textured("skin"), { images: skin })), "implicit-spec-invalid")).toEqual([]);
  expect(of(lintPart(implicitPart(textured("nope"), { images: skin })), "implicit-spec-invalid")).toHaveLength(1);
  // A function-form images field is not statically known: never a false error.
  expect(of(lintPart(implicitPart(textured("nope"), { images: () => ({}) })), "implicit-spec-invalid")).toEqual([]);
});

test("implicit-spec-invalid: the same spec built many times is one finding", () => {
  const part = partWith((k) => k.union([0, 1, 2].map(() => k.implicit({ root: { kind: "spher", r: 5 } }))));
  expect(of(lintPart(part), "implicit-spec-invalid")).toHaveLength(1);
});

test("implicit-spec-invalid: a spec driven by params lints clean at its defaults", () => {
  const part = partWith((k, p) => k.implicit({ root: { kind: "capsule", b: [0, p.len, 0], r: p.r } }), { defaults: { len: 20, r: 3 } });
  expect(of(lintPart(part), "implicit-spec-invalid")).toEqual([]);
});

// --- implicit-thin-feature --------------------------------------------------

const ballAndPlate = (extra = {}) => ({ root: { kind: "union", children: [
  { kind: "sphere", r: 10 }, { kind: "box", size: [20, 20, 0.5], at: [0, 0, 12] },
] }, ...extra });

test("implicit-thin-feature: a plate thinner than two cells warns, naming both tiers", () => {
  const [f, ...rest] = of(lintPart(implicitPart(ballAndPlate())), "implicit-thin-feature");
  expect(rest).toEqual([]);
  expect(f.severity).toBe("warning");
  expect(f.message).toMatch(/0\.50 mm/);
  expect(f.message).toMatch(/preview/);
  expect(f.message).toMatch(/print/);
});

test("implicit-thin-feature: quiet when both grids resolve the thinnest feature", () => {
  expect(of(lintPart(implicitPart({ root: { kind: "sphere", r: 10 }, resolution: 0.6, preview: 1.5 })), "implicit-thin-feature")).toEqual([]);
  expect(of(lintPart(implicitPart(ballAndPlate({ preview: 0.2, resolution: 0.2 }))), "implicit-thin-feature")).toEqual([]);
});

test("implicit-thin-feature: names only the tier that fails", () => {
  const [f] = of(lintPart(implicitPart(ballAndPlate({ preview: 0.2 }))), "implicit-thin-feature");
  expect(f.message).toMatch(/print/);
  expect(f.message).not.toMatch(/preview/);
});

// --- implicit-blend-eats-child ----------------------------------------------

const blended = (k) => ({ root: { kind: "union", k, children: [{ kind: "sphere", r: 10 }, { kind: "sphere", r: 1, at: [11, 0, 0] }] } });

test("implicit-blend-eats-child: a blend wider than a child warns, naming the child", () => {
  const [f, ...rest] = of(lintPart(implicitPart(blended(4))), "implicit-blend-eats-child");
  expect(rest).toEqual([]);
  expect(f.severity).toBe("warning");
  expect(f.message).toContain("root.children[1]");
});

test("implicit-blend-eats-child: quiet when the blend is narrower than every child", () => {
  expect(of(lintPart(implicitPart(blended(1))), "implicit-blend-eats-child")).toEqual([]);
});

test("implicit-blend-eats-child: a contact attach k wider than a piece warns", () => {
  const spec = (k) => ({ frames: { j: { at: [6, 0, 0] } }, root: { kind: "contact", attach: [{ a: "big", b: "small", near: "j", radius: 2, k }], children: [
    { kind: "sphere", r: 10, label: "big" }, { kind: "sphere", r: 1.5, at: [11, 0, 0], label: "small" },
  ] } });
  expect(of(lintPart(implicitPart(spec(5))), "implicit-blend-eats-child")).toHaveLength(1);
  expect(of(lintPart(implicitPart(spec(1))), "implicit-blend-eats-child")).toEqual([]);
});

// A damped blend of n children moves a surface by up to 0.854k · (1 − 1/√n) (k/4 for two),
// and with two children it is within 0.011k of the plain blend. So a damped node with two
// children warns like a plain one. One with three or more uses the relaxed k/4 threshold (a
// heuristic, not a bound) for a child only where two other children come within k of it:
// THICK touches the capsule's far end, so the capsule meets two pieces; FAR does not.
const THICK = { kind: "sphere", r: 10, at: [31, 0, 0] };
const FAR = { kind: "sphere", r: 10, at: [-40, 0, 0] };
const dampedBlend = (kind, k, extra = {}, more = []) => ({ root: { kind, k, damped: true, ...extra, children: [{ kind: "sphere", r: 10 }, { kind: "capsule", a: [11, 0, 0], b: [20, 0, 0], r: 1.5 }, ...more] } });
const damped3 = (kind, k, extra = {}) => dampedBlend(kind, k, extra, [THICK]);
const dampedFar = (kind, k, extra = {}) => dampedBlend(kind, k, extra, [FAR]);
const eats = (spec) => of(lintPart(implicitPart(spec)), "implicit-blend-eats-child");

test("implicit-blend-eats-child: a plain blend wider than a thin child still warns, with no 'damped' in it", () => {
  const [f, ...rest] = eats(dampedBlend("union", 8, { damped: undefined }));
  expect(rest).toEqual([]);
  expect(f.message).toBe("k.implicit: root blends with k = 8.00 mm, wider than root.children[1] (3.00 mm thick) — the blend swallows it into a blob");
  expect(f.message).not.toContain("damped");
  expect(f.hint).toContain("narrower than the thinnest child");
});

test("implicit-blend-eats-child: a plain blend of three children keeps the plain threshold", () => {
  expect(eats(damped3("union", 2.5, { damped: undefined }))).toEqual([]);
  expect(eats(damped3("union", 9, { damped: undefined }))).toHaveLength(1);
});

test("implicit-blend-eats-child: a damped blend of two children warns like a plain one", () => {
  for (const kind of ["union", "subtract", "intersect"]) {
    expect(eats(dampedBlend(kind, 2.5))).toEqual([]);
    const [f, ...rest] = eats(dampedBlend(kind, 9));
    expect(rest).toEqual([]);
    expect(f.message).not.toContain("damped");
    expect(f.hint).toContain("narrower than the thinnest child");
  }
});

test("implicit-blend-eats-child: a damped union of three children warns only past four times the child's thickness", () => {
  expect(eats(damped3("union", 9))).toEqual([]);
  expect(eats(damped3("union", 12))).toEqual([]);
  const [f, ...rest] = eats(damped3("union", 13));
  expect(rest).toEqual([]);
  expect(f.severity).toBe("warning");
  expect(f.message).toContain("(damped)");
  expect(f.message).toContain("more than four times the thickness of root.children[1]");
  expect(f.message).toContain("— the blend swallows it");
  expect(f.hint).toContain("narrower than four times the thinnest child");
});

test("implicit-blend-eats-child: a damped subtract and a damped intersect of three children follow the damped threshold", () => {
  for (const kind of ["subtract", "intersect"]) {
    expect(eats(damped3(kind, 9))).toEqual([]);
    expect(eats(damped3(kind, 12))).toEqual([]);
    expect(eats(damped3(kind, 13))).toHaveLength(1);
  }
});

test("implicit-blend-eats-child: a thin child meeting only one other piece of a damped three-way blend keeps the plain threshold", () => {
  // goo's crisp union is damped since 0.230, but a sheet in it meets only the body: a two-way
  // joint, which warns as it did while that union was plain.
  for (const kind of ["union", "subtract", "intersect"]) {
    expect(eats(dampedFar(kind, 2.5))).toEqual([]);
    const [f, ...rest] = eats(dampedFar(kind, 9));
    expect(rest).toEqual([]);
    expect(f.message).not.toContain("damped");
    expect(f.message).toContain("wider than root.children[1] (3.00 mm thick)");
  }
  // The same node with a third piece at the capsule's other end melts in a crowd: relaxed.
  expect(eats(damped3("union", 9))).toEqual([]);
});

test("implicit-blend-eats-child: goo's crisp union warns for a sheet thinner than the fillet, and not for one thicker", async () => {
  const { goo, gooSheet } = await import("../src/framework/domains/organic/goo.js");
  const body = [{ kind: "sphere", r: 12, at: [0, 0, 20] }, { kind: "sphere", r: 10, at: [15, 0, 20] }];
  const sheet = (r) => gooSheet([0, 0, 25], [30, 0, 25], [10, 20, 30], { r });
  const lint = (r) => eats({ preview: 1, root: goo({ melt: body, crisp: [sheet(r), { kind: "sphere", r: 3, at: [-30, 0, 0] }], fillet: 2 }) });
  expect(lint(1.2)).toEqual([]);             // 2.4 mm thick, the fillet 2: no warning
  const [f, ...rest] = lint(0.6);            // 1.2 mm thick: swallowed, as before 0.230
  expect(rest).toEqual([]);
  expect(f.message).toContain("blends with k = 2.00 mm, wider than");
});

test("implicit-blend-eats-child: damped: false behaves as a plain blend", () => {
  expect(eats(damped3("union", 9, { damped: false }))).toHaveLength(1);
  expect(eats(damped3("union", 9, { damped: false }))[0].message).not.toContain("damped");
});

// Lint has no geometry for a solid leaf, so its thickness is unknown: the rule never names a
// solid leaf, however thin, and still judges the blend's other children.
test("implicit-blend-eats-child: a solid leaf is never judged; its siblings still are", () => {
  const foil = (k) => k.box({ size: [40, 40, 0.5] });
  const spec = (k, sibling) => ({ root: { kind: "union", k: 4, children: [{ kind: "solid", solid: foil(k) }, sibling] } });
  expect(of(lintPart(partWith((k) => k.implicit(spec(k, { kind: "sphere", r: 10 })))), "implicit-blend-eats-child")).toEqual([]);
  const [f, ...rest] = of(lintPart(partWith((k) => k.implicit(spec(k, { kind: "sphere", r: 1, at: [0, 0, 2] })))), "implicit-blend-eats-child");
  expect(rest).toEqual([]);
  expect(f.message).toContain("root.children[1]");
});

// --- implicit-csg-in-disguise -----------------------------------------------

const drilled = (extra = {}) => ({ root: { kind: "subtract", children: [
  { kind: "box", size: [20, 20, 20] }, { kind: "cylinder", r: 3, h: 30 },
], ...extra } });

test("implicit-csg-in-disguise: boxes and cylinders with sharp booleans are a note", () => {
  const r = lintPart(implicitPart(drilled()));
  expect(r.notes.filter((f) => f.rule === "implicit-csg-in-disguise")).toHaveLength(1);
});

test("implicit-csg-in-disguise: a blend, a round or a curved primitive makes it organic", () => {
  expect(of(lintPart(implicitPart(drilled({ k: 1 }))), "implicit-csg-in-disguise")).toEqual([]);
  expect(of(lintPart(implicitPart({ root: { kind: "round", r: 1, child: drilled().root } })), "implicit-csg-in-disguise")).toEqual([]);
  const sphere = { root: { kind: "subtract", children: [{ kind: "sphere", r: 10 }, { kind: "cylinder", r: 3, h: 30 }] } };
  expect(of(lintPart(implicitPart(sphere)), "implicit-csg-in-disguise")).toEqual([]);
});

// --- implicit-lipschitz-low -------------------------------------------------

const exprSpec = (sdf, extra = {}) => ({ root: { kind: "expr", sdf, box: [[-12, -12, -12], [12, 12, 12]], ...extra } });

test("implicit-lipschitz-low: a formula steeper than its declared lipschitz warns", () => {
  const [f, ...rest] = of(lintPart(implicitPart(exprSpec("return length(p) * 3.0 - 30.0;"))), "implicit-lipschitz-low");
  expect(rest).toEqual([]);
  expect(f.severity).toBe("warning");
  expect(f.message).toContain("root");
  expect(f.message).toMatch(/3\.0/);
});

test("implicit-lipschitz-low: quiet when lipschitz covers the slope, and on a true distance", () => {
  expect(of(lintPart(implicitPart(exprSpec("return length(p) * 3.0 - 30.0;", { lipschitz: 3 }))), "implicit-lipschitz-low")).toEqual([]);
  expect(of(lintPart(implicitPart(exprSpec("return length(p) - 10.0;"))), "implicit-lipschitz-low")).toEqual([]);
});

test("implicit-lipschitz-low: a box distance written with max and abs kinks is quiet", () => {
  const box = "vec3 q = abs(p) - vec3(8.0, 6.0, 4.0); return length(max(q, vec3(0.0))) + min(max(q.x, max(q.y, q.z)), 0.0);";
  expect(of(lintPart(implicitPart(exprSpec(box))), "implicit-lipschitz-low")).toEqual([]);
});

test("implicit-lipschitz-low: an expr reading a texture is skipped", () => {
  const spec = exprSpec("return length(p) * 3.0 - 30.0 + texture(skin, p.xy);", { textures: { skin: { image: "skin" } } });
  const r = lintPart(implicitPart(spec, { images: { skin: new URL("file:///skin.png") } }));
  expect(of(r, "implicit-spec-invalid")).toEqual([]);
  expect(of(r, "implicit-lipschitz-low")).toEqual([]);
});

test("implicit-lipschitz-low: deterministic across runs", () => {
  const part = implicitPart(exprSpec("return length(p) * 3.0 - 30.0;"));
  expect(lintPart(part).warnings).toEqual(lintPart(part).warnings);
});

test("an invalid spec gets only implicit-spec-invalid", () => {
  const r = lintPart(implicitPart({ root: { kind: "union", k: 40, children: [{ kind: "box", size: [1, 1, 0.1] }, { kind: "spher" }] } }));
  expect(all(r).filter((f) => f.rule.startsWith("implicit-")).map((f) => f.rule)).toEqual(["implicit-spec-invalid"]);
});

// --- implicit-needs-manifold ------------------------------------------------

test("implicit-needs-manifold: k.implicit in a part pinned to OCCT is an error", () => {
  const [f] = of(lintPart(implicitPart({ root: { kind: "sphere", r: 5 } }, { meta: { title: "T", backend: "occt" } })), "implicit-needs-manifold");
  expect(f.severity).toBe("error");
  expect(f.path).toBe("meta.backend");
});

test("implicit-needs-manifold: k.implicit beside a shell (which routes the part to OCCT) is an error", () => {
  const part = partWith((k) => k.union([k.implicit({ root: { kind: "sphere", r: 5 } }), k.box({ size: [4, 4, 4] }).shell({ thickness: 1 })]));
  expect(of(lintPart(part), "implicit-needs-manifold")).toHaveLength(1);
});

test("implicit-needs-manifold: a Manifold pin beside a shell is not this rule's error", () => {
  // The pin wins, so the part builds on Manifold and fails on the shell, which
  // manifold-backend-uses-occt-op already reports.
  const part = partWith((k) => k.union([k.implicit({ root: { kind: "sphere", r: 5 } }), k.box({ size: [4, 4, 4] }).shell({ thickness: 1 })]),
    { meta: { title: "T", backend: "manifold" } });
  const r = lintPart(part);
  expect(of(r, "implicit-needs-manifold")).toEqual([]);
  expect(of(r, "manifold-backend-uses-occt-op")).toHaveLength(1);
});

test("implicit-needs-manifold: a function-selector fillet in any sub-part is an error, whatever the pin", () => {
  // measure, STL and 3MF build the whole part on one backend: the fillet needs OCCT, k.implicit Manifold.
  const parts = (edges) => ({
    grip: { views: ["main"], build: (k) => k.implicit({ root: { kind: "sphere", r: 5 } }) },
    plate: { views: ["main"], build: (k) => k.box({ size: [9, 9, 3] }).fillet({ r: 1, edges }) },
  });
  for (const meta of [{ title: "T" }, { title: "T", backend: "manifold" }]) {
    const [f, ...rest] = of(lintPart(partWith(null, { meta, parts: parts((e) => e.inDirection("Z")) })), "implicit-needs-manifold");
    expect(rest).toEqual([]);
    expect(f.severity).toBe("error");
    expect(f.message).toMatch(/`fillet` with a function selector needs OCCT/);
  }
  expect(of(lintPart(partWith(null, { parts: parts({ dir: "Z" }) })), "implicit-needs-manifold")).toEqual([]);
});

test("implicit-needs-manifold: quiet on Manifold and without k.implicit", () => {
  expect(of(lintPart(implicitPart({ root: { kind: "sphere", r: 5 } }, { meta: { title: "T", backend: "manifold" } })), "implicit-needs-manifold")).toEqual([]);
  expect(of(lintPart(partWith((k) => k.box({ size: [1, 1, 1] }), { meta: { title: "T", backend: "occt" } })), "implicit-needs-manifold")).toEqual([]);
});

// --- implicit-needs-manifold covers k.subdiv -------------------------------

const subdivPart = (extra) => partWith((k) => k.subdiv(k.cage({ box: { size: [10, 10, 10] } })), extra);

test("implicit-needs-manifold: k.subdiv in a part pinned to OCCT is an error naming k.subdiv", () => {
  const [f, ...rest] = of(lintPart(subdivPart({ meta: { title: "T", backend: "occt" } })), "implicit-needs-manifold");
  expect(rest).toEqual([]);
  expect(f.severity).toBe("error");
  expect(f.path).toBe("meta.backend");
  expect(f.message).toMatch(/k\.subdiv/);
  expect(`${f.message} ${f.hint}`).not.toMatch(/k\.implicit/);
  expect(f.hint).toMatch(/k\.subdiv/);
});

test("implicit-needs-manifold: k.subdiv beside a shell (which routes the part to OCCT) is an error naming k.subdiv", () => {
  const part = partWith((k) => k.union([k.subdiv(k.cage({ box: { size: [10, 10, 10] } })), k.box({ size: [4, 4, 4] }).shell({ thickness: 1 })]));
  const [f, ...rest] = of(lintPart(part), "implicit-needs-manifold");
  expect(rest).toEqual([]);
  expect(f.severity).toBe("error");
  expect(f.message).toMatch(/k\.subdiv/);
});

test("implicit-needs-manifold: k.subdiv beside a function-selector fillet is an error naming k.subdiv", () => {
  const parts = {
    whale: { views: ["main"], build: (k) => k.subdiv(k.cage({ box: { size: [10, 10, 10] } })) },
    plate: { views: ["main"], build: (k) => k.box({ size: [9, 9, 3] }).fillet({ r: 1, edges: (e) => e.inDirection("Z") }) },
  };
  const [f, ...rest] = of(lintPart(partWith(null, { parts })), "implicit-needs-manifold");
  expect(rest).toEqual([]);
  expect(f.severity).toBe("error");
  expect(f.message).toMatch(/the build calls k\.subdiv, which only the Manifold backend can build, but `fillet` with a function selector needs OCCT/);
  expect(`${f.message} ${f.hint}`).not.toMatch(/k\.implicit/);
});

test("implicit-needs-manifold: a part with both ops names both", () => {
  const build = (k) => k.subdiv(k.cage({ box: { size: [10, 10, 10] } })).union(k.implicit({ root: { kind: "sphere", r: 5 } }));
  const [f] = of(lintPart(partWith(build, { meta: { title: "T", backend: "occt" } })), "implicit-needs-manifold");
  expect(f.message).toMatch(/the build calls k\.implicit and k\.subdiv, which only the Manifold backend can build/);
});

test("implicit-needs-manifold: the k.implicit-only messages are unchanged", () => {
  const [f] = of(lintPart(implicitPart({ root: { kind: "sphere", r: 5 } }, { meta: { title: "T", backend: "occt" } })), "implicit-needs-manifold");
  expect(f.message).toBe("the build calls k.implicit, which only the Manifold backend can build, but meta.backend pins OCCT");
  expect(f.hint).toBe("Remove `meta.backend: \"occt\"` (or set it to \"manifold\"): the OCCT build throws on k.implicit.");
});

test("implicit-needs-manifold: quiet for k.subdiv on Manifold", () => {
  expect(of(lintPart(subdivPart({ meta: { title: "T", backend: "manifold" } })), "implicit-needs-manifold")).toEqual([]);
  expect(of(lintPart(subdivPart()), "implicit-needs-manifold")).toEqual([]);
});

test("a cage edit that throws is lint's ordinary build-throws error", () => {
  const r = lintPart(partWith((k) => { const c = k.cage({ box: { size: [10, 10, 10] } }); c.extrude("nope", { by: 1 }); return k.subdiv(c); }));
  const thrown = r.errors.filter((f) => /cage: no face "nope"/.test(f.message));
  expect(thrown).toHaveLength(1);
  expect(thrown[0].rule).toBe("build-throws");
});

// --- surface strokes: k.subdiv(cage, { detail, on }) --------------------------

const fold = (more = {}) => ({ kind: "fold", path: [[-4, 0, 12], [4, 0, 12]], from: "-y", width: 1.5, depth: 0.5, ...more });
const stem = (k, bend) => {
  const c = k.cage({ box: { size: [20, 20, 20] } });
  let cur = "+z:0,0";
  for (let i = 0; i < 6; i++) cur = c.extrude(cur, { by: 6, id: `ring${i}` });
  if (bend !== undefined) c.skin(limb("stem", {
    at: [0, 0, 25], toward: [0, 0, 1], bendToward: [0, -1, 0], joints: [{ name: "knee", range: [0, 90] }], lengths: [21], r: [13, 13],
  }).pose({ bend: { knee: bend } }));
  return c;
};
const strokesNeedOn = (build) => of(lintPart(partWith(build)), "subdiv-strokes-need-on");

test("a malformed stroke is lint's ordinary build-throws error, with the build's own message", () => {
  const refused = {
    'subdiv: detail[0] kind must be "fold", "soft" or "panel", not "crease"': { detail: [fold({ kind: "crease" })] },
    'subdiv: detail[1] ("lip") depth is missing: a fold needs path, width and depth': { detail: [fold(), fold({ name: "lip", depth: undefined })] },
    "subdiv: detail[0] width must be a number of mm above 0, not NaN": { detail: [fold({ width: NaN })] },
    'subdiv: unknown option "details" — subdiv takes detail and on': { details: [fold()] },
  };
  for (const [message, options] of Object.entries(refused)) {
    const r = lintPart(partWith((k) => k.subdiv(stem(k), options)));
    expect(r.errors.map((f) => [f.rule, f.path])).toEqual([["build-throws", "parts.body.build"]]);
    expect(r.errors[0].message).toContain(message);
  }
  const other = lintPart(partWith((k) => k.subdiv(stem(k), { on: k.cage({ box: { size: [9, 9, 9] } }), detail: [fold()] })));
  expect(other.errors.map((f) => f.message).join()).toContain("the cage in `on` must have the same faces");
});

test("strokes on an unposed cage lint clean", () => {
  const r = lintPart(partWith((k) => k.subdiv(stem(k), { detail: [fold()] })));
  expect(all(r).filter((f) => /subdiv|build-throws|invalid-op/.test(f.rule))).toEqual([]);
});

test("subdiv-strokes-need-on: strokes on a cage that skin posed, with no `on`, are one warning", () => {
  const [f, ...rest] = strokesNeedOn((k) => k.union([k.subdiv(stem(k, 40), { detail: [fold()] }), k.subdiv(stem(k, 10), { detail: [fold()] })]));
  expect(rest).toEqual([]);
  expect(f.severity).toBe("warning");
  expect(f.message).toBe("the strokes are placed on the posed cage, so they slide over the skin as it moves; pass the unposed cage as `on`");
  expect(f.hint).toContain("#subdiv-strokes-need-on");
  // At a rest pose too: skin was called, so a slider will move the skin.
  expect(strokesNeedOn((k) => k.subdiv(stem(k, 0), { detail: [fold()] }))).toHaveLength(1);
});

test("subdiv-strokes-need-on: quiet with `on`, without skin, and with no strokes", () => {
  expect(strokesNeedOn((k) => k.subdiv(stem(k, 40), { on: stem(k), detail: [fold()] }))).toEqual([]);
  expect(strokesNeedOn((k) => k.subdiv(stem(k), { detail: [fold()] }))).toEqual([]);
  expect(strokesNeedOn((k) => k.subdiv(stem(k, 40)))).toEqual([]);
  expect(strokesNeedOn((k) => k.subdiv(stem(k, 40), { detail: [] }))).toEqual([]);
});

// --- solid leaves in the geometry-free probe --------------------------------
// The probe records a spec as JSON, where a nested solid reads as `{}`. It also records
// where the real (probe) solids sat, so lint can tell one from a value the author wrote.

const implicitFindings = (r) => all(r).filter((f) => f.rule.startsWith("implicit"));
const plate = (k) => k.box({ min: [-10, -10, 0], max: [10, 10, 4] });

test("a part whose implicit tree has a solid leaf lints clean", () => {
  const r = lintPart(partWith((k) => k.implicit({ root: { kind: "union", k: 4, children: [
    { kind: "solid", solid: plate(k) }, { kind: "sphere", r: 6, at: [0, 0, 6] }] } })));
  expect(implicitFindings(r)).toEqual([]);
  expect(r.errors).toEqual([]);
});

test("a solid leaf with a non-solid still reports the spec error through lint", () => {
  for (const solid of [5, "box", {}, { _hash: "x" }]) {
    const r = lintPart(partWith((k) => k.implicit({ root: { kind: "solid", solid } })));
    expect(of(r, "implicit-spec-invalid").map((f) => f.message).join("\n"), JSON.stringify(solid))
      .toMatch(/root\.solid: must be a solid/);
  }
});

test("a written {} beside a real solid at the same place is its own call, and its own error", () => {
  const r = lintPart(partWith((k) => {
    k.implicit({ root: { kind: "solid", solid: plate(k) } });
    return k.implicit({ root: { kind: "solid", solid: {} } });
  }));
  expect(of(r, "implicit-spec-invalid")).toHaveLength(1);
});

test("a 2D shape is not a solid leaf", () => {
  const r = lintPart(partWith((k) => k.implicit({ root: { kind: "solid", solid: k.shape2d([[0, 0], [1, 0], [1, 1]]) } })));
  expect(of(r, "implicit-spec-invalid").map((f) => f.message).join("\n")).toMatch(/root\.solid: must be a solid/);
});

test("validateImplicit inside a build accepts the probe's solid", async () => {
  const { validateImplicit } = await import("../src/framework/domains/organic/index.js");
  const r = lintPart(partWith((k) => {
    const spec = { root: { kind: "offset", d: 1, child: { kind: "solid", solid: plate(k) } } };
    validateImplicit(spec);
    return k.implicit(spec);
  }));
  expect(r.errors).toEqual([]);
  expect(implicitFindings(r)).toEqual([]);
});

test("a contact group with a solid child lints without searching the field", () => {
  const r = lintPart(partWith((k) => k.implicit({ root: { kind: "contact", children: [
    { kind: "solid", solid: plate(k), label: "plate" }, { kind: "sphere", r: 6, at: [0, 0, 6], label: "ball" }] } })));
  expect(r.errors).toEqual([]);
  expect(implicitFindings(r)).toEqual([]);
});

test("k.implicitFrames over a solid leaf records, does not throw, and lints clean", () => {
  const r = lintPart(partWith((k) => {
    const spec = { frames: { tip: { at: [0, 0, 10] } }, root: { kind: "solid", solid: plate(k), frame: "tip", label: "p" } };
    k.implicitFrames(spec);
    return k.implicit({ ...spec, root: { kind: "offset", d: 1, child: spec.root } });
  }));
  expect(r.errors).toEqual([]);
  expect(implicitFindings(r)).toEqual([]);
  const bad = lintPart(partWith((k) => { k.implicitFrames({ root: { kind: "solid", solid: 5 } }); return k.box({ size: [1, 1, 1] }); }));
  expect(of(bad, "implicit-spec-invalid").map((f) => f.message)).toEqual(["k.implicitFrames spec is invalid: root.solid: must be a solid (the result of a kernel op)"]);
});

test("implicit-csg-in-disguise: a lone solid leaf, or solids joined sharply, is a note", () => {
  const lone = lintPart(partWith((k) => k.implicit({ root: { kind: "solid", solid: plate(k) } })));
  const [f, ...rest] = of(lone, "implicit-csg-in-disguise");
  expect(rest).toEqual([]);
  expect(f.message).toBe("k.implicit builds only solid leaves, boxes, cylinders and halfspaces with sharp booleans. It remeshes solids you already have, and the result is approximate.");
  expect(f.hint).toBe("Join the solids with the standard ops (union, cut, k.box, k.cylinder). They are exact and faster. Keep a solid leaf for what k.implicit adds: a blend (k > 0), an offset, an onion, a displace or detail.");
  const sharp = lintPart(partWith((k) => k.implicit({ root: { kind: "union", children: [
    { kind: "solid", solid: plate(k) }, { kind: "solid", solid: k.sphere(4), at: [0, 0, 6] }] } })));
  expect(of(sharp, "implicit-csg-in-disguise")).toHaveLength(1);
});

test("implicit-csg-in-disguise: a blend or an offset over solids is what k.implicit is for", () => {
  const blended = lintPart(partWith((k) => k.implicit({ root: { kind: "union", k: 2, children: [
    { kind: "solid", solid: plate(k) }, { kind: "solid", solid: k.sphere(4), at: [0, 0, 6] }] } })));
  expect(of(blended, "implicit-csg-in-disguise")).toEqual([]);
  const grown = lintPart(partWith((k) => k.implicit({ root: { kind: "offset", d: 1, child: { kind: "solid", solid: plate(k) } } })));
  expect(of(grown, "implicit-csg-in-disguise")).toEqual([]);
});

test("implicit-csg-in-disguise: the message for a tree without solids is unchanged", () => {
  const [f] = of(lintPart(implicitPart(drilled())), "implicit-csg-in-disguise");
  expect(f.message).toBe("k.implicit builds only boxes, cylinders and halfspaces with sharp booleans — plain CAD, meshed approximately");
});

test("implicit-thin-feature: a thin shell over a solid warns for the print grid, without a preview prediction", () => {
  const r = lintPart(partWith((k) => k.implicit({ resolution: 0.6, root: { kind: "onion", t: 0.4, child: { kind: "solid", solid: plate(k) } } })));
  const [f, ...rest] = of(r, "implicit-thin-feature");
  expect(rest).toEqual([]);
  expect(f.message).toMatch(/the print grid \(0\.60 mm\)/);
  expect(f.message).not.toMatch(/preview grid/);
});

test("implicit-thin-feature: a solid-leaf spec with a declared preview judges that grid too", () => {
  const r = lintPart(partWith((k) => k.implicit({ preview: 1, resolution: 0.6, root: { kind: "onion", t: 0.4, child: { kind: "solid", solid: plate(k) } } })));
  expect(of(r, "implicit-thin-feature")[0].message).toMatch(/the preview grid \(1\.00 mm\) and the print grid/);
});

test("a cyclic value inside a k.implicit spec lints promptly, as it did before solid leaves", () => {
  // Two self-references double a naive walk at every level; the probe skips the cycle. The
  // JSON copy of such a spec is "<unserializable>", so lint skips the call, as before.
  const cyclic = () => { const a = {}; a.x = a; a.y = a; return a; };
  const t = performance.now();
  const plain = lintPart(implicitPart({ root: { kind: "sphere", r: 2, junk: cyclic() } }));
  const withSolid = lintPart(partWith((k) => k.implicit({ root: { kind: "solid", solid: plate(k), junk: cyclic() } })));
  expect(performance.now() - t).toBeLessThan(2000);
  for (const r of [plain, withSolid]) expect(r).toEqual({ ok: true, errors: [], warnings: [], notes: [] });
});
