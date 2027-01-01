// docs/domains/organic.md holds its claims to the code. The guide is written for an agent
// that has nothing else, so every example it shows must be what the code does:
// - every runnable ```js block is executed, in order, in one scope (with a real Manifold
//   kernel `k`); a top-level statement followed by `// <value>` (on its line, or on the `//`
//   lines right after it) must deep-equal that value, read from the guide text itself;
// - the worked example's part is measured and verified, and its probe output is the one shown;
// - the node and detail tables list exactly the grammar's kinds, with its required and
//   optional fields (so the guide fails when the grammar grows);
// - every quoted error and warning is produced, verbatim, by a real call;
// - the numbers in the prose (defaults, limits, the preview ladder) are the code's.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeAll, expect, test } from "vitest";
import { bootManifoldKernel } from "../src/testing/manifold.js";
import { measure, verify } from "../src/oracle.js";
import { lintPart } from "../src/lint.js";
import { limb } from "../src/framework/domains/kinematics/index.js";
import { matchPattern } from "../src/testing/error-patterns.js";
import { FINER_ONLY } from "../src/framework/geometry/subdiv/smooth.js";
import { readStrokes } from "../src/framework/geometry/subdiv/stroke-read.js";
import * as organic from "../src/framework/domains/organic/index.js";
import organicManifest from "../src/framework/domains/organic/manifest.js";
import { NODE_KINDS, DETAIL_KINDS } from "../src/framework/geometry/implicit/grammar.js";
import { compileImplicit, choosePreviewEdge, IMPLICIT_DEFAULTS } from "../src/framework/geometry/implicit/index.js";
import { PREVIEW_LADDER } from "../src/framework/geometry/implicit/preview-edge.js";
import { MAX_GRID_CELLS, MAX_SAMPLES } from "../src/framework/geometry/implicit/sparse.js";
import { TEXTURE_LIMITS } from "../src/framework/geometry/implicit/textures.js";
import { BULGE_DEFAULT, MAX_OWNER_K, DETAIL_SEAM_FADE } from "../src/framework/geometry/implicit/contact.js";
import { finishKernel } from "../src/framework/geometry/kernel-front.js";
import { implicitDistance } from "../src/framework/geometry/implicit/distance.js";
import { handSpec } from "./fixtures/implicit-trees.js";
import whale, { whaleCage } from "../src/parts/organic-whale.js";
import cageHandPart, { cageHand } from "../src/parts/cage-hand.js";
import { MAX_CAGE_FACES } from "../src/framework/geometry/subdiv/cage.js";
import { levelFor, subdivide, SUBDIV_TOLERANCE, MAX_SUBDIV_LEVEL, MIN_SUBDIV_LEVEL, SUBDIV_MAX_TRIANGLES } from "../src/framework/geometry/subdiv/surface.js";

const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const guide = read("../docs/domains/organic.md");
const fences = (lang, text = guide) => [...text.matchAll(new RegExp("```" + lang + "\\n([\\s\\S]*?)```", "g"))].map((m) => m[1]);
const section = (heading, level = "##") => {
  const start = guide.indexOf(`\n${level} ${heading}\n`);
  expect(start, `no "${level} ${heading}"`).toBeGreaterThanOrEqual(0);
  const end = guide.slice(start + 1).search(/\n#{2,3} /);
  return guide.slice(start, end === -1 ? undefined : start + 1 + end);
};
// A JSON round trip drops undefined fields and Float64 noise the same way the guide prints.
const plain = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
// Comment text → value: an annotation after a run of 2+ spaces is prose, not value.
const valueText = (comment) => comment.trim().split(/\s{2,}/)[0];
const evalValue = (text) => new Function(`return (${text});`)();

/**
 * One runnable block → a script. A statement at column 0 ending in `;` with a `// value`
 * becomes a check; one with no comment takes its value from the `//` lines right after it.
 * A worked example's `export default` becomes a `const` named in `PART_NAMES`, in order (the
 * paw is `part`), so later blocks and the tests can use it.
 */
const PART_NAMES = ["part", "hookPart"];
let partsSeen = 0;
function toScript(block) {
  const named = block.replace(/^export default /m, () => `const ${PART_NAMES[partsSeen++]} = `);
  const lines = named.split("\n").filter((l) => !/^import /.test(l));
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const m = /^([^\s/].*?;)\s*\/\/ (.*)$/.exec(line);
    if (m && !/^(const|let) /.test(m[1])) {
      out.push(`check(${JSON.stringify(m[1])}, () => (${m[1].slice(0, -1)}), ${JSON.stringify(valueText(m[2]))});`);
      continue;
    }
    // A line that closes a statement (`}));`) is not a statement of its own.
    if (/^[^\s/)}\]].*;$/.test(line) && !/^(const|let) /.test(line) && /^\/\/ /.test(lines[i + 1] ?? "")) {
      const parts = [];
      while (/^\/\/ /.test(lines[i + 1] ?? "")) parts.push(valueText(lines[++i].slice(3)));
      out.push(`check(${JSON.stringify(line)}, () => (${line.slice(0, -1)}), ${JSON.stringify(parts.join(" "))});`);
      continue;
    }
    out.push(line);
  }
  return out.join("\n");
}

let k, scope;
beforeAll(async () => {
  k = await bootManifoldKernel({ meshFields: true }); // the guide's solid-leaf examples (a worker job loads it by itself)
  const checked = [];
  const check = (src, run, text) => {
    expect(plain(run()), src).toEqual(evalValue(text));
    checked.push(src);
  };
  const body = `${fences("js").map(toScript).join("\n")}\nreturn { part, pawSpec, hookPart, hookSpec, countersunk, whaleCage, cageHand, poseDigits, blobSpec, stalk, fingerDetail, drawnFinger };`;
  scope = new Function("k", "limb", "implicitDistance", "check", ...Object.keys(organic), body)(k, limb, implicitDistance, check, ...Object.values(organic));
  scope.checked = checked;
});

test("every runnable example in the guide returns the value it shows", () => {
  expect(fences("js").length).toBeGreaterThanOrEqual(7);
  expect(scope.checked.length).toBe(108);   // every shown value; a parse change that drops one fails here
});

test("the import line names exactly the partforge/organic exports", () => {
  const line = 'import { validateImplicit, ImplicitSpecError, ImplicitSizeError, IMPLICIT_NODE_KINDS, IMPLICIT_DETAIL_KINDS, cage, gooRandom, gooStrand, gooSheet, gooDrip, goo, onSurface, gooPuddle, gooWeb, gooSection } from "partforge/organic";';
  expect(guide).toContain(line);
  expect(Object.keys(organic).sort()).toEqual(["IMPLICIT_DETAIL_KINDS", "IMPLICIT_NODE_KINDS", "ImplicitSizeError", "ImplicitSpecError", "cage", "goo", "gooDrip", "gooPuddle", "gooRandom", "gooSection", "gooSheet", "gooStrand", "gooWeb", "onSurface", "validateImplicit"]);
});

// A markdown table's rows → { kind: [required[], optional[]] }, from its first three columns.
function tableKinds(text) {
  const out = {};
  for (const row of text.split("\n").filter((l) => /^\| `/.test(l))) {
    const [kind, req, opt] = row.split("|").slice(1, 4).map((c) => [...c.matchAll(/`([^`]+)`/g)].map((m) => m[1]));
    out[kind[0]] = [req.sort(), opt.sort()];
  }
  return out;
}
const schemaKinds = (kinds) => Object.fromEntries(Object.entries(kinds).map(([kind, s]) => [kind, [Object.keys(s.req).sort(), Object.keys(s.opt ?? {}).sort()]]));

test("the node table lists exactly the grammar's node kinds and fields", () => {
  const table = tableKinds(section("Node reference"));
  expect(Object.keys(table)).toEqual(organic.IMPLICIT_NODE_KINDS);
  expect(table).toEqual(schemaKinds(NODE_KINDS));
});

test("the detail table lists exactly the grammar's detail kinds and fields", () => {
  const table = tableKinds(section("Surface detail"));
  expect(Object.keys(table)).toEqual(organic.IMPLICIT_DETAIL_KINDS);
  expect(table).toEqual(schemaKinds(DETAIL_KINDS));
});

test("the spec options table lists exactly the options k.implicit takes", () => {
  const rows = section("The spec").split("\n").filter((l) => /^\| `/.test(l)).map((l) => /`(\w+)`/.exec(l)[1]);
  expect(rows).toEqual(["frames", "root", "detail", "resolution", "preview"]);
  expect(() => organic.validateImplicit({ root: { kind: "sphere", r: 1 }, quality: 1 })).toThrow("quality: unknown option");
  expect(() => organic.validateImplicit({ root: { kind: "sphere", r: 1 }, preview: 0.04 })).toThrow("preview: must be a number ≥ 0.05");
});

test("every quoted error and warning is the code's own", () => {
  const errors = section("Errors and warnings");
  const [errorBlock, warningBlock] = fences("text", errors).map((b) => b.trim().split("\n"));
  const triggers = [
    () => k.implicitFrames({ root: { kind: "union", children: [{ kind: "sphere", r: 2 }, { kind: "contact", children: [{ kind: "sphere", r: 2 }, { kind: "sphere", r: 2 }] }] } }),
    () => k.implicitFrames({ root: { kind: "halfspace", normal: "z" } }),
    () => k.implicitFrames({ root: { kind: "expr", box: [[-1, -1, -1], [1, 1, 1]], sdf: "return lenght(p) - 1.0;" } }),
    () => k.implicitFrames({ root: { kind: "bend", radius: 5, child: { kind: "capsule", b: [0, 0, 30], r: 2 } } }),
    () => k.implicitFrames({ root: { kind: "sphere", r: 5 }, detail: [{ kind: "texture", image: "skin", amplitude: 0.3, size: [20, 20] }] }),
    () => k.implicit({ root: { kind: "subtract", children: [{ kind: "sphere", r: 2 }, { kind: "sphere", r: 5 }] }, preview: 1 }),
    () => k.implicit({ root: { kind: "box", size: [1000, 1000, 1000] }, preview: 0.05 }),
    // A solid with no volume, and a mesh with one open triangle (a host kernel's solid).
    () => k.implicit({ root: { kind: "solid", solid: k.sphere(5).intersect(k.sphere(5).translate([20, 0, 0])) } }),
    () => k.implicit({ root: { kind: "solid", solid: { _hash: "open", toMesh: () => ({ positions: Float32Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0) }) } } }),
  ];
  const caught = triggers.map((f) => { try { f(); } catch (e) { return e; } throw new Error(`no throw: ${f}`); });
  expect(caught.map((e) => e.message)).toEqual(errorBlock);
  expect(caught.map((e) => e.name)).toEqual([...Array(5).fill("ImplicitSpecError"), "Error", "ImplicitSizeError", "ImplicitSpecError", "ImplicitSpecError"]);
  expect(caught[6]).toBeInstanceOf(organic.ImplicitSizeError);
  expect(caught[6].code).toBe("IMPLICIT_SIZE");
  expect(caught[0]).toBeInstanceOf(organic.ImplicitSpecError);

  // The warning, from a real build's warnings.
  k.takeBuildWarnings();
  k.implicit({ root: { kind: "box", size: [30, 30, 1.6] }, preview: 1 });
  expect(k.takeBuildWarnings()).toEqual(warningBlock);

  // validateImplicit's message is the issues joined, and k.implicit throws the same error.
  const bad = { root: { kind: "sphere", r: -1, wobble: 2 } };
  let v, b;
  try { organic.validateImplicit(bad); } catch (e) { v = e; }
  try { k.implicit(bad); } catch (e) { b = e; }
  expect(v.message).toBe(`implicit: ${v.issues.join("; ")}`);
  expect(b.message).toBe(v.message);
  expect(b.code).toBe("IMPLICIT_SPEC");
  // The structural solid-leaf issue the prose quotes.
  const notSolid = /structural issue, which\s+`validateImplicit` also finds: `([^`]+)`/.exec(errors)[1];
  let ns;
  try { organic.validateImplicit({ root: { kind: "solid", solid: 5 } }); } catch (e) { ns = e; }
  expect(ns.issues).toEqual([notSolid]);
  expect(errors).toContain("`implicit-limbs-miss-target`");
  expect(read("../docs/ERROR-PATTERNS.md")).toContain("\n## implicit-limbs-miss-target\n");
});

test("the backend messages are the code's own", () => {
  const backend = section("Backend: Manifold only");
  const occtMessage = fences("text", backend)[0].trim();
  expect(read("../src/framework/geometry/occt-backend.js")).toContain(JSON.stringify(occtMessage).slice(1, -1).replace(/\\"/g, '\\"'));
  const fallback = /throws\s+`([^`]+)`/.exec(backend)[1];
  expect(() => finishKernel({}).implicit({ root: { kind: "sphere", r: 1 } })).toThrow(fallback);
  expect(finishKernel({}).implicitFrames({ root: { kind: "sphere", r: 1, label: "a" } }).report().labels.a.center).toEqual([0, 0, 0]);
});

test("the prose's numbers are the code's", () => {
  const res = section("Resolution, preview and cost");
  expect(IMPLICIT_DEFAULTS.resolution).toBe(0.6);
  expect(section("The spec")).toContain("Default `0.6`");
  expect(res).toContain(`${PREVIEW_LADDER.slice(0, -1).join(", ")} and ${PREVIEW_LADDER.at(-1)} mm`);
  expect(res).toContain("2·10¹⁰ cells");
  expect(MAX_GRID_CELLS).toBe(2e10);
  expect(res).toContain("24,000,000 samples");
  expect(MAX_SAMPLES).toBe(24_000_000);
  expect(res).toContain(`${TEXTURE_LIMITS.maxSide} px per side`);
  expect(res).toContain(`${TEXTURE_LIMITS.maxTexelsPerPart.toLocaleString("en-US")} texels`);
  const contact = section("Blends and contact", "###");
  expect(contact).toContain(`\`bulge\` (mm, default ${BULGE_DEFAULT})`);
  expect(contact).toContain(`at most ${MAX_OWNER_K}`);
  expect(section("Surface detail")).toContain(`within ${DETAIL_SEAM_FADE} mm of a crease`);
  // The automatic preview: the paw at 0.5 mm, the hand fixture at 1.5 mm.
  expect(res).toContain("paw previews at\n  0.5 mm, and the hand fixture at 1.5 mm");
  const paw = scope.pawSpec(scope.part.defaults);
  expect(choosePreviewEdge(compileImplicit(paw))).toBe(0.5);
  const { preview, ...hand } = handSpec();
  expect(choosePreviewEdge(compileImplicit(hand))).toBe(1.5);
});

test("validateImplicit checks structure only; k.implicitFrames compiles", () => {
  const formula = { root: { kind: "expr", box: [[-1, -1, -1], [1, 1, 1]], sdf: "return lenght(p) - 1.0;" } };
  const nested = { root: { kind: "union", children: [{ kind: "contact", children: [{ kind: "sphere", r: 2 }, { kind: "sphere", r: 2 }] }] } };
  const image = { root: { kind: "sphere", r: 5 }, detail: [{ kind: "texture", image: "skin", amplitude: 0.3, size: [20, 20] }] };
  for (const spec of [formula, nested, image]) {
    expect(() => organic.validateImplicit(spec)).not.toThrow();
    expect(() => k.implicitFrames(spec)).toThrow(organic.ImplicitSpecError);
  }
  expect(() => organic.validateImplicit(image, { imageNames: new Set(["bark"]) })).toThrow('unknown image "skin"');
});

test("lint compiles the tree, and the guide lists every organic rule", () => {
  const partWith = (spec) => ({
    meta: { title: "t", backend: "manifold" }, parameters: [], defaults: {},
    parts: { a: { label: "A", views: ["v"], build: (kk) => kk.implicit(spec) } }, views: { v: { label: "V" } },
  });
  const errs = (spec) => lintPart(partWith(spec)).errors.map((f) => f.rule);
  expect(errs({ root: { kind: "sphere", r: -1, wobble: 1 } })).toEqual(["implicit-spec-invalid"]);
  expect(errs({ root: { kind: "expr", box: [[-1, -1, -1], [1, 1, 1]], sdf: "return lenght(p);" } })).toEqual(["implicit-spec-invalid"]);
  expect(errs({ root: { kind: "sphere", r: 1 } })).toEqual([]);
  expect(errs({ frames: {} })).toContain("invalid-op-options");
  const lintSection = section("What lint and verify check");
  for (const { id } of organicManifest.lintRules) expect(lintSection, id).toContain(`\`${id}\``);
  expect(lintSection).toContain("default pose");
  expect(lintSection).toContain("src/parts/organic-hand.js");
});

test("the worked example builds, measures and verifies as the guide says", () => {
  const { part } = scope;
  const r = measure(k, part, "paw");
  const [, left, right] = /under `probes\.frames`\.\nIts tip origins are `([^`]+)` for `left\.tip` and\n`([^`]+)` for `right\.tip`/
    .exec(section("Worked example: a two-toe paw"));
  expect(r.probes.frames.frames["left.tip"].origin).toEqual(JSON.parse(left));
  expect(r.probes.frames.frames["right.tip"].origin).toEqual(JSON.parse(right));
  expect(plain(r.probes.frames)).toEqual(plain(k.implicitFrames(scope.pawSpec(part.defaults)).report()));
  // Calling report() inside a probe fails lint, as the guide warns.
  const reporting = { ...part, probes: { frames: (kk, p) => kk.implicitFrames(scope.pawSpec(p)).report().frames } };
  expect(lintPart(reporting).errors.map((f) => f.rule)).toEqual(["unknown-solid-op"]);
  expect(section("Reporting frames: `k.implicitFrames`")).toContain("the lint error `unknown-solid-op`");
  const solid = k.implicit(scope.pawSpec(part.defaults));
  expect(solid.boundingBox().min[2]).toBeCloseTo(-3.6, 1);
  expect(verify(k, part).ok).toBe(true);
  expect(lintPart(part).errors).toEqual([]);
});

test("the wall hook builds, verifies and lints as the guide says", () => {
  const { hookPart: part, hookSpec, countersunk } = scope;
  const text = section("Worked example: a wall hook").replace(/\s+/g, " ");
  const p = part.defaults;
  // Its sizes: a 40 × 70 × 5 plate, a 10 mm arm, one blended union of two solid leaves.
  const spec = hookSpec(k, p);
  expect(spec.root.kind).toBe("union");
  expect(spec.root.k).toBe(4);
  expect(spec.root.children.map((c) => c.kind)).toEqual(["solid", "solid"]);
  expect(spec.root.children[0].solid.boundingBox().size.map((v) => Math.round(v * 1e6) / 1e6)).toEqual([40, 5, 70]);
  expect(text).toContain("a 0.75 mm preview grid and a 0.5 mm print grid");
  expect([spec.preview, spec.resolution]).toEqual([0.75, 0.5]);
  expect(text).toContain("the 4 mm blend");

  // The box, and verify (watertight, two holes); lint is clean.
  const solid = part.parts.hook.build(k, p);
  const box = solid.boundingBox();
  const [, lo, hi] = /box is `([^`]+)` to `([^`]+)`/.exec(text);
  expect(box.min.map((v) => Math.round(v) + 0)).toEqual(JSON.parse(lo));
  expect(box.max.map((v) => Math.round(v) + 0)).toEqual(JSON.parse(hi));
  expect(box.max[1]).toBeCloseTo(5 + p.reach + 6, 1);
  expect(verify(k, part).ok).toBe(true);
  expect(lintPart(part).errors).toEqual([]);
  expect(lintPart(part).warnings).toEqual([]);

  // "Above z = 30 the blended body is still exactly the plate": the blend stops far below the
  // holes, and the holes clear the joint by more than k (the arm's top meets the plate at z = 20).
  expect(text).toContain("Above z = 30 the blended body is still exactly the plate");
  const above = k.implicit(spec).intersect(k.box({ min: [-25, -1, 30], max: [25, 5.5, 75] }));
  expect(above.volume()).toBeCloseTo(40 * 5 * 40, 3);
  for (const z of [48, 62]) {
    const hole = countersunk(k, z).boundingBox();
    expect(hole.max[1]).toBeGreaterThan(5);   // the countersink opens on the front face
    expect(hole.min[2] - (15 + 5)).toBeGreaterThan(spec.root.k);
  }
  // At every reach the ball stays below the lower hole.
  const reach = part.parameters[0].advanced.find((c) => c.key === "reach");
  expect(15 + reach.max + 6).toBeLessThan(countersunk(k, 48).boundingBox().min[2]);
});

test("the curved-wall boss's fillet claim is the code's", () => {
  const text = section("Solids in a tree", "###");
  const near = JSON.parse(/`edges: \{ near: ([^}]+) \}`/.exec(text)[1]);
  // The block's own solids (built again: the beforeAll scope's handles may be freed by now).
  const sharp = k.cylinder({ r: 12, h: 40, center: true }).rotateY(90).union(k.cylinder({ r: 4, h: 18 }));
  expect(section("Solids in a tree", "###")).toContain("const pipe = k.cylinder({ r: 12, h: 40, center: true }).rotateY(90);\nconst stem = k.cylinder({ r: 4, h: 18 });");
  expect(sharp.fillet({ r: 2, edges: { near } }).volume()).toBeGreaterThan(sharp.volume());
});

test("the guide is indexed by the core guide and points at its neighbours", () => {
  // implicitDistance is shown imported from where it ships.
  expect(section("Jointed bodies")).toContain('import { implicitDistance } from "partforge/geometry";');
  expect(read("../src/framework/geometry/polygon.js")).toMatch(/export \{ implicitDistance \}/);
  expect(read("../docs/AUTHORING-PARTS.md")).toContain("[`docs/domains/organic.md`](domains/organic.md)");
  expect(guide).toContain("test/fixtures/implicit-trees.js");
  expect(guide).toContain("docs/domains/kinematics.md");
});

test("the Goo section names every helper, the reference part, and the code's rules", async () => {
  // The section with its ### subsections (section() stops at the first).
  const text = guide.slice(guide.indexOf("\n## Goo\n"), guide.indexOf("\n## A controlled surface"));
  const helpers = ["gooRandom", "gooStrand", "gooSheet", "gooDrip", "gooPuddle", "gooWeb", "gooSection", "goo", "onSurface"];
  const rows = section("Goo").split("\n").filter((l) => /^\| `/.test(l)).map((l) => /`(\w+)\(/.exec(l)[1]);
  expect(rows).toEqual(helpers);
  for (const h of helpers) expect(typeof organic[h], h).toBe("function");
  expect(text).toContain("`src/parts/slime-stand.js`");
  expect(organicManifest.referenceParts).toContain("src/parts/slime-stand.js");
  expect(guide).toContain("`damped: true`");
  expect(section("Node reference")).toContain("| `triangle` |");
  // The blend bounds the guide states.
  const blends = section("Blends and contact", "###").replace(/\s+/g, " ");
  expect(blends).toContain("`(n − 1) · k/4`");
  expect(blends).toContain("`c = (2 + √2)/4 · k`");
  expect(blends).toContain("`c · (1 − 1/√n)`");
  // The examples run inside the Goo section (each its own fenced block).
  expect(fences("js", text).length).toBeGreaterThanOrEqual(8);
  // The worked example's cut and its mesh-boolean twin leave the same flat base.
  const box = k.implicit(scope.blobSpec).boundingBox();
  expect(box.min[2]).toBeCloseTo(0, 6);
  expect(box.max[2]).toBeCloseTo(55, 0);
  // The slime stand's own rules: its cuts are mesh booleans after meshing, its grids are
  // its own, and gooeyness runs 3–12 from a default of 6.
  const { default: stand, slimeSpec } = await import("../src/parts/slime-stand.js");
  const spec = slimeSpec(stand.defaults);
  expect([spec.preview, spec.resolution]).toEqual([1.2, 0.6]);
  expect(text).toContain("The slime stand uses 1.2 mm and\n  0.6 mm");
  const gooey = stand.parameters.flatMap((g) => g.controls).find((c) => c.key === "gooeyness");
  expect([gooey.min, gooey.max, stand.defaults.gooeyness]).toEqual([3, 12, 6]);
  expect(organic.goo({ melt: [{ kind: "sphere", r: 1 }] }).k).toBe(6);
  expect(text).toContain("runs from 3 to 12; `goo`'s default\n  is 6");
  // Droop: the stand's control and gooWeb's range, as the guide states them, and the
  // droop rules (14 to 18) word for word in the JSDoc, the types and the guide.
  const droopC = stand.parameters.flatMap((g) => g.controls).find((c) => c.key === "droop");
  expect([droopC.min, droopC.max, droopC.step, stand.defaults.droop]).toEqual([0, 0.5, 0.05, 0.25]);
  const flat = (s) => s.replace(/\n\s*\*?\s*/g, " ").replace(/\s+/g, " ");
  expect(flat(text)).toContain("Droop control (0 to 0.5, default 0.25) passes `droop`");
  expect(flat(text)).toContain("`droop` (0 to 0.5, default 0) lets");
  const droopRules = (s) => { const t = flat(s); return t.slice(t.indexOf("14. With `droop`"), t.indexOf("The first `branches`")).trim(); };
  const guideRules = droopRules(text);
  expect(guideRules).toMatch(/^14\..*15\..*16\..*17\..*18\./);
  expect(droopRules(read("../src/framework/domains/organic/goo.js"))).toBe(guideRules);
  expect(droopRules(read("../types/organic.d.ts"))).toBe(guideRules);
  // gooSkin was withdrawn before release: the guide points at the stand's contactNode.
  expect(organic.gooSkin).toBeUndefined();
  expect(text).not.toMatch(/gooSkin/);
  expect(text).toContain("`contactNode`");
  expect(read("../src/parts/slime-stand.js")).toMatch(/function contactNode\(/);
});

// The recipe's part file is fenced `javascript`, not `js`: it is a whole module (imports,
// exports), so it is not one of the blocks run as one script above, and the count of 96
// shown values does not include it. It is checked here instead: byte for byte against
// test/fixtures/goo-recipe.js, which test/goo-recipe.test.js lints and builds.
test("the slime-stand recipe's part file is test/fixtures/goo-recipe.js, byte for byte", async () => {
  const text = section("Recipe: a slime stand for any object", "###");
  const blocks = fences("javascript", text);
  expect(blocks).toHaveLength(1);
  expect(fences("javascript")).toHaveLength(1);
  const fixture = read("./fixtures/goo-recipe.js");
  expect(blocks[0]).toBe(fixture);
  // Its line count, as the guide states it: lines that are not blank and not comments.
  const codeLines = fixture.split("\n").filter((l) => l.trim() && !/^\s*\/\//.test(l)).length;
  expect(text).toContain(`(${codeLines} lines of\ncode against`);
  // The part imports only the two subpaths an agent's part may use.
  const imports = [...fixture.matchAll(/from "([^"]+)"/g)].map((m) => m[1]);
  expect(imports).toEqual(["partforge/geometry", "partforge/organic"]);
  // The controls and ranges the guide lists are the part's, in its order.
  const { default: recipe } = await import("./fixtures/goo-recipe.js");
  const listed = [...text.replace(/\s+/g, " ").matchAll(/(?:, |: |and )([A-Z][a-z]+(?: [a-z]+)?) \((\d+(?:\.\d+)?) to (\d+(?:\.\d+)?)/g)]
    .map((m) => [m[1], Number(m[2]), Number(m[3])]);
  const own = recipe.parameters.flatMap((g) => g.controls).map((c) => [c.label, c.min, c.max]);
  // "Webs and Membranes (0 to 1)" names two controls with one range.
  const expanded = listed.flatMap(([label, min, max]) => (label === "Membranes" ? [["Webs", min, max], [label, min, max]] : [[label, min, max]]));
  expect(expanded).toEqual(own);
});

// The subdivision cage section.
const cageSection = () => section("A controlled surface: the subdivision cage");

test("the guide's whaleCage is the reference part's, line for line", () => {
  const file = read("../src/parts/organic-whale.js");
  const fn = /^export (function whaleCage[\s\S]*?\n\})\n/m.exec(file)[1];
  const block = fences("js", section("Worked example: a whale", "###"))[0];
  expect(block).toContain(fn);
  expect(block).toContain(/^const CAGE_LENGTH = .*;$/m.exec(file)[0]);
  const p = whale.defaults;
  expect(scope.whaleCage(k, p).snapshot()).toEqual(whaleCage(k, p).snapshot());
  expect(organicManifest.referenceParts).toContain("src/parts/organic-whale.js");
  expect(guide).toContain("`src/parts/organic-whale.js`");
  expect(guide).not.toContain("There is no reference part file");
});

test("the whale's numbers in the guide are the code's", () => {
  const text = section("Worked example: a whale", "###");
  const snap = whaleCage(k, whale.defaults).snapshot();
  const tris = (level) => (subdivide(snap, level).indices.length / 3).toLocaleString("en-US");
  const at = (tier) => levelFor(snap, SUBDIV_TOLERANCE[tier], { maxTriangles: SUBDIV_MAX_TRIANGLES[tier] });
  const preview = at("preview"), print = at("print");
  expect(preview.met && print.met).toBe(true);
  expect(text).toContain(`Its cage has ${snap.faces.length} faces.`);
  expect(text).toContain(`previews at level ${preview.level} (${tris(preview.level)} triangles)`);
  expect(text).toContain(`prints at level ${print.level} (${tris(print.level)} triangles)`);
});

test("the guide's hand is the reference part's, line for line", () => {
  const file = read("../src/parts/cage-hand.js");
  const block = fences("js", section("Worked example: a hand that follows its limbs", "###"))[0];
  // The file from its kinematics import to the end of poseDigits, with cageHand's export
  // dropped (the guide's blocks run as one script).
  const example = /^import \{ limb \}[\s\S]*?\nfunction poseDigits[\s\S]*?\n\}\n/m.exec(file)[0];
  expect(example).toContain("export function cageHand(");
  expect(block).toContain(example.replace(/^export function cageHand\(/m, "function cageHand("));
  // The guide's functions make the part's cage, and the shown params are its defaults.
  const handParams = /^const handParams = (\{[\s\S]*?\});$/m.exec(block)[1];
  expect(evalValue(handParams)).toEqual(cageHandPart.defaults);
  const d = cageHandPart.derive(cageHandPart.defaults);
  expect(plain(scope.poseDigits(cageHandPart.defaults))).toEqual(plain(d));
  expect(scope.cageHand(k.cage, d).snapshot()).toEqual(cageHand(k.cage, d).snapshot());
  expect(scope.cageHand(k.cage, null).snapshot()).toEqual(cageHand(k.cage, null).snapshot());
  expect(organicManifest.referenceParts).toContain("src/parts/cage-hand.js");
  // "within 1 mm of its cage tip" at the defaults, and "the same 370 faces" at every pose.
  const c = cageHand(k.cage, d);
  for (const [n, posed] of Object.entries(d)) expect(Math.hypot(...posed.report.tip.map((v, i) => v - c.centroid(`${n}Tip`)[i])), n).toBeLessThan(1);
  const text = section("Worked example: a hand that follows its limbs", "###");
  expect(text).toContain(`the same ${c.faces().length} faces`);
  // The ranges the prose gives are the part's.
  const controls = Object.fromEntries(cageHandPart.parameters.flatMap((g) => g.controls).map((ctl) => [ctl.key, [ctl.min, ctl.max]]));
  expect(controls.indexKnuckle).toEqual([-10, 90]);
  expect(controls.indexCurl).toEqual([0, 100]);
  expect(controls.thumbAbduct).toEqual([0, 70]);
  expect(controls.thumbOppose).toEqual([-22, 98]);
  expect(controls.thumbCurl).toEqual([0, 60]);
  expect(text).toContain("(`thumbAbduct`, 0° to 70°)");
  expect(text).toContain("(`thumbOppose`, -22° to 98°)");
  expect(text).toContain("(`thumbCurl`, 0° to 60°)");
  // The handles the prose shows are the part's.
  expect(cageHandPart.handles.thumb).toEqual({ on: "thumb", drag: "angles", params: ["thumbCurl"], joints: { abduct: "thumbAbduct", oppose: { param: "thumbOppose", scale: -1 }, mcp: "thumbCurl" } });
  expect(cageHandPart.handles.index).toEqual({ on: "index", drag: "angles", params: ["indexKnuckle", "indexCurl"], joints: { mcp: "indexKnuckle", pip: "indexCurl" } });
  expect(d.thumb.bones.joints.map((j) => j.name)).toEqual(["abduct", "oppose", "mcp", "ip"].map((j) => `thumb.${j}`));
});

test("the guide's hand builds clean open, at its defaults and as a fist, at preview and at print", async () => {
  const { createManifoldKernel } = await import("../src/framework/geometry/manifold-backend.js");
  const Module = (await import("manifold-3d")).default;
  const wasm = await Module(); wasm.setup();
  const print = createManifoldKernel(wasm, { quality: "print" });
  const controls = cageHandPart.parameters.flatMap((g) => g.controls);
  const open = Object.fromEntries(controls.map((c) => [c.key, 0]));
  const fist = { ...Object.fromEntries(controls.map((c) => [c.key, c.max])), thumbOppose: -22, thumbAbduct: 0 };
  for (const p of [open, cageHandPart.defaults, fist]) {
    const digits = scope.poseDigits(p);
    k.takeBuildWarnings();
    expect(k.subdiv(scope.cageHand(k.cage, digits)).volume()).toBeGreaterThan(50000);
    expect(k.takeBuildWarnings()).toEqual([]);
    print.takeBuildWarnings();
    expect(print.subdiv(scope.cageHand(print.cage, digits)).volume()).toBeGreaterThan(50000);
    expect(print.takeBuildWarnings()).toEqual([]);
  }
  // The recipe's rule, on a 20 mm thick limb bent 90° over three rings: rings a quarter
  // of the thickness long build, shorter ones fold through themselves.
  const bent = (by) => {
    const c = print.cage({ box: { size: [20, 20, 20] } });
    let cur = c.extrude("+z:0,0", { by: 20 });
    for (let i = 0; i < 3; i++) {
      const hinge = c.centroid(cur);
      cur = c.extrude(cur, { by });
      c.rotate(cur, { axis: "x", deg: 30, about: hinge });
    }
    c.extrude(cur, { by: 20 });
    return c;
  };
  expect(print.subdiv(bent(5)).volume()).toBeGreaterThan(0);
  expect(() => print.subdiv(bent(2))).toThrow(/^subdiv: the body passes through itself/);
});

test("every quoted skin error is the code's own", () => {
  const text = section("Posing a cage with limbs: `skin`", "###");
  const [quoted] = fences("text", text).map((b) => b.trim().split("\n"));
  const message = (f) => { try { f(); } catch (e) { return e.message; } return "no error"; };
  const { cage } = organic;
  // The guide's own fixtures, built again here.
  const stalk = () => {
    const c = cage({ box: { size: [20, 20, 20] } });
    let cur = "+z:0,0";
    for (let i = 0; i < 10; i++) cur = c.extrude(cur, { by: 6, id: `ring${i}` });
    c.extrude(cur, { by: 5, scale: 0.6, id: "end" });
    return c;
  };
  const fork = () => {
    const c = cage({ box: { size: [50, 20, 20], segs: [3, 1, 1] } });
    for (const [name, col] of [["left", 0], ["right", 2]]) {
      let cur = `+z:${col},0`;
      for (let i = 0; i < 6; i++) cur = c.extrude(cur, { by: 6, id: `${name}${i}` });
      c.extrude(cur, { by: 4, scale: 0.6, id: `${name}End` });
    }
    return c;
  };
  const straight = { toward: [0, 0, 1], bendToward: [0, -1, 0] };
  const prongs = ["left", "right"].map((name, i) => limb(name, { ...straight, at: [i ? 50 / 3 : -50 / 3, 0, 19], joints: [{ name: "base", range: [0, 90] }], lengths: [31], r: [14, 12] }).pose({}));
  const arm = limb("arm", { ...straight, at: [0, 0, 25], joints: ["elbow"], lengths: [50], r: [15, 15] }).pose({});
  const palm = limb("palm", { ...straight, joints: ["wrist"], lengths: [40], r: [20, 20] });
  const triggers = [
    () => stalk().skin(limb("arm", { ...straight, at: [0, 0, 25], joints: ["elbow"], lengths: [50] }).pose({})),
    () => stalk().skin(limb("arm", { ...straight, at: [0, 0, 125], joints: ["elbow"], lengths: [50], r: [12, 10] }).pose({})),
    () => fork().skin(prongs, { set: [{ faces: ["+z:1,0"], follow: { lefft: 1 } }] }),
    () => fork().skin(prongs, { set: [{ faces: ["+z:1,0"], follow: { left: 0.7, right: 0.6 } }] }),
    () => fork().skin(prongs, { set: [{ faces: ["-z:0,0"], turn: { "left.bse": 1 } }] }),
    () => fork().skin(prongs, { set: [{ faces: ["-z:0,0"], turn: { "left.base": 1 } }] }),
    () => fork().skin(prongs, { blends: 3 }),
    () => { const c = stalk(); c.skin(arm); c.extrude("end", { by: 3 }); },
    () => cage({ box: { size: [20, 20, 20], segs: [2, 1, 1] }, mirror: "yz" }).skin(arm),
    () => stalk().skin(limb("index", { ...straight, parent: "palm.tip", joints: ["mcp"], lengths: [30], r: [10, 9] }).pose({}, palm.pose({}))),
  ];
  expect(triggers.map(message)).toEqual(quoted);
});

test("the cage section's limits and tolerances are the code's", () => {
  const surface = section("The surface: `k.subdiv`", "###");
  expect(surface).toContain(`${SUBDIV_TOLERANCE.preview} mm for preview, ${SUBDIV_TOLERANCE.print} mm for print`);
  expect(surface).toContain(`The levels run from\n  ${MIN_SUBDIV_LEVEL} to ${MAX_SUBDIV_LEVEL}`);
  const n = (x) => x.toLocaleString("en-US");
  expect(surface.replace(/\s+/g, " ")).toContain(
    `no level past ${n(SUBDIV_MAX_TRIANGLES.preview)} triangles for preview or ${n(SUBDIV_MAX_TRIANGLES.print)} triangles for print`);
  expect(surface).toContain(`at most ${MAX_CAGE_FACES.toLocaleString("en-US")} faces`);
  // "a ball about 84% as wide": the one-face-per-side cube's width over the cube's.
  const b = k.subdiv(k.cage({ box: { size: [20, 20, 20] } })).boundingBox();
  expect(surface).toContain(`a ball about ${Math.round(100 * (b.max[0] - b.min[0]) / 20)}%`);
  expect(cageSection()).toContain("`k.cage` and `k.subdiv` are kernel ops");
});

test("every quoted cage and subdiv error is the code's own", async () => {
  const errors = section("Cage errors", "###");
  const [cageBlock, subdivBlock] = fences("text", errors).map((b) => b.trim().split("\n"));
  const fish = () => k.cage({ box: { size: [60, 30, 20], segs: [4, 2, 1] }, mirror: "xz" });
  const grown = () => { const c = fish(); c.extrude("+y:0,0", { by: 12 }); return c; };
  const bar = () => { const c = k.cage({ box: { size: [40, 20, 20], segs: [2, 1, 1] } }); c.extrude("+x:0,0", { by: 10 }); return c; };
  const ring = k.cage({ box: { size: [30, 30, 30], segs: [3, 3, 3] } });
  const cube = k.cage({ box: { size: [10, 10, 10] } }).snapshot();
  const cageTriggers = [
    () => bar().move("+x:0,0", [1, 0, 0]),
    () => grown().extrude("+y:9,0", { by: 1 }),
    () => fish().extrude("+z:1,1~", { by: 1 }),
    () => k.cage({ box: { size: [10, 10, 10] }, mirror: "xz" }),
    () => fish().extrude(["+y:1,0", "+y:3,0"], { by: 1 }),
    () => ring.extrude(["+z:0,0", "+z:1,0", "+z:2,0", "+z:0,1", "+z:2,1", "+z:0,2", "+z:1,2", "+z:2,2"], { by: 1 }),
    () => grown().extrude("-z:1,1", { by: 1, id: "+y:0,0>" }),
    () => k.cage({ box: { size: [10, 10, 10], segs: [30, 30, 30] } }),
    () => bar().rotate("+z:0,0", { axis: "up", deg: 10 }),
    () => k.cage({ box: { size: [10, 2, 4], segs: [[1, 3, 5], 1, 2] } }),
    () => k.cage({ mirror: "yz", box: { size: [10, 2, 4], segs: [[1, 4, 3, 2], 1, 1] } }),
    () => bar().extrude("+z:0,0", { by: 6, steps: [1, 1], scale: 0.9 }),
    () => bar().extrude("+z:0,0", { by: 6, steps: [1, 0, 1] }),
    () => bar().move(["+y:0,0", "-y:0,0"], 1),
    () => bar().faces("", { facing: "up" }),
    () => bar().faces("", { towards: "+x" }),
    () => k.cage({ box: { size: [10, 10, 10] }, spine: [] }),
    () => k.cage({ spine: [{ at: [0, 0, 0], size: [20, 10] }] }),
    () => k.cage({ spine: [{ at: [0, 0, 0], size: [20, 10] }, { at: [10, 0, 0], size: 20 }] }),
    () => k.cage({ spine: [{ at: [0, 0, 0], size: [20, 10] }, { at: [0, 0, 0], size: [20, 10] }] }),
    () => k.cage({ spine: [{ at: [0, 0, 0], size: [20, 10] }, { at: [30, 4, 0], size: [20, 10] }], mirror: "xz" }),
    () => k.cage({ mesh: { points: cube.points, faces: cube.faces.slice(0, 5) } }),
    () => k.cage({ mesh: { points: cube.points, faces: cube.faces.map((f) => f.slice().reverse()) } }),
  ];
  const message = (f) => { try { f(); } catch (e) { return e.message; } throw new Error(`no throw: ${f}`); };
  expect(cageTriggers.map(message)).toEqual(cageBlock);
  // The rules the prose states, beside the quoted errors.
  expect(message(() => grown().extrude("-z:1,1", { by: 1, id: "fin~" }))).toMatch(/^cage: extrude id may not contain "~"/);
  // A body through itself: the print error; the warning at preview is the same text.
  const { createManifoldKernel } = await import("../src/framework/geometry/manifold-backend.js");
  const Module = (await import("manifold-3d")).default;
  const wasm = await Module(); wasm.setup();
  const print = createManifoldKernel(wasm, { quality: "print" });
  const through = (kk) => { const c = kk.cage({ box: { size: [20, 20, 20] } }); c.extrude("+x:0,0", { by: -25, scale: 0.3 }); return c; };
  const flat = (kk) => { const c = kk.cage({ box: { size: [20, 20, 20] } }); c.move("+x:0,0", [-20, 0, 0]); return c; };
  expect([
    message(() => print.subdiv(through(print))),
    message(() => k.subdiv(flat(k))),
    message(() => k.subdiv(whaleCage(k, whale.defaults).snapshot())),
  ]).toEqual(subdivBlock);
  k.takeBuildWarnings();
  k.subdiv(through(k));
  expect(k.takeBuildWarnings()).toEqual([subdivBlock[0]]);
  // The two tolerance warnings' wording, with their two numbers left open: the first when
  // level 5 is not fine enough (a 200 mm cube with one face per side, at print), the
  // second when the triangle limit stops the level.
  const warnings = [...errors.matchAll(/`(subdiv: the surface is within [^`]+)`/g)].map((m) => m[1].replace(/\s+/g, " "));
  expect(warnings).toHaveLength(2);
  const re = (w) => new RegExp(`^${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace("<n>", "[0-9.e+]+").replace("<tolerance>", "0\\.05")}$`);
  const { meshSubdiv } = await import("../src/framework/geometry/subdiv/index.js");
  expect(meshSubdiv(k.cage({ box: { size: [200, 200, 200] } }).snapshot(), "print").warnings).toEqual([expect.stringMatching(re(warnings[0]))]);
  const out = meshSubdiv(k.cage({ box: { size: [40, 20, 20], segs: [2, 1, 1] } }).snapshot(), "print", { maxTriangles: 200 });
  expect(out.warnings).toEqual([expect.stringMatching(re(warnings[1]))]);
  // A face crossing itself, as the Validity section quotes it.
  const fold = /named once, as\s+`([^`]+)`/.exec(section("Validity", "###"))[1];
  const folded = k.cage({ box: { size: [20, 20, 20], segs: [2, 2, 2] } });
  folded.extrude("+x:0,0", { by: -30, scale: 1.5 });
  k.takeBuildWarnings();
  k.subdiv(folded);
  expect(k.takeBuildWarnings().map(String).join("\n")).toMatch(new RegExp(`[:;] ${fold.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(;|$)`));
});

// "Drawing on the surface": k.subdiv(cage, { detail, on }).
const drawing = () => section("Drawing on the surface", "###");
const messageOf = (f) => { try { f(); } catch (e) { return e.message; } throw new Error(`no throw: ${f}`); };
const warningsOf = (kk, build) => { kk.takeBuildWarnings(); build(); return kk.takeBuildWarnings(); };
const bootPrint = async () => {
  const { createManifoldKernel } = await import("../src/framework/geometry/manifold-backend.js");
  const wasm = await (await import("manifold-3d")).default(); wasm.setup();
  return createManifoldKernel(wasm, { quality: "print" });
};

test("the strokes table lists exactly the kinds and fields k.subdiv takes", () => {
  const table = tableKinds(drawing());
  const snap = k.cage({ box: { size: [9, 9, 9] } }).snapshot();
  const refusal = (stroke) => messageOf(() => readStrokes({ detail: [stroke] }, snap));
  const words = (text) => text.split(/, | and /).sort();
  expect(refusal({ kind: "x" })).toContain(`kind must be ${Object.keys(table).map((n) => `"${n}"`).join(", ").replace(/, ([^,]*)$/, " or $1")}`);
  for (const [kind, [needs, takes]] of Object.entries(table)) {
    expect(words(/ needs (.*)$/.exec(refusal({ kind }))[1]), kind).toEqual(needs);
    expect(words(/ takes (.*)$/.exec(refusal({ kind, x: 1 }))[1]), kind).toEqual([...needs, ...takes].sort());
  }
});

test("the drawing section's limits and defaults are the code's", () => {
  const text = drawing().replace(/\s+/g, " ");
  const snap = k.cage({ box: { size: [9, 9, 9] } }).snapshot();
  const path = [[0, 0, 9], [1, 0, 9], [1, 1, 9]];
  const lowered = (stroke) => readStrokes({ detail: [stroke] }, snap).strokes[0];
  const refused = (stroke) => messageOf(() => lowered(stroke));
  const fold = { kind: "fold", path, width: 1, depth: 0 };
  const { fade, rim, wobble } = lowered(fold), { edge } = lowered({ kind: "panel", path, height: 1 });
  expect(text).toContain(`(0 to 0.5, default ${fade})`);
  expect(text).toContain(`(0 to 1, default ${rim})`);
  expect(text).toContain(`(0 to 1, default ${wobble})`);
  expect(text).toContain(`border is (default ${edge})`);
  expect(refused({ ...fold, fade: 0.6 })).toContain("from 0 to 0.5");
  expect(refused({ ...fold, rim: 1.1 })).toContain("from 0 to 1");
  expect(refused({ ...fold, wobble: 1.1 })).toContain("from 0 to 1");
  expect(text).toContain("`depth` is 0 or more");
  expect(refused({ ...fold, depth: -1 })).toContain("0 or more");
  expect(text).toContain("at most 500 strokes");
  expect(messageOf(() => readStrokes({ detail: Array(501).fill(fold) }, snap))).toContain("at most 500");
  expect(refused({ kind: "panel", path: [...path, path[0]], height: 1 })).toContain("closes itself");
});

test("the drawn finger builds with no warnings at every pose, at both qualities, and a pose changes only amounts", async () => {
  const { drawnFinger, fingerDetail, stalk } = scope;
  for (const kk of [k, await bootPrint()])
    for (const bend of [{ elbow: 0, wrist: 0 }, { elbow: 60, wrist: 40 }, { elbow: 90, wrist: 60 }])
      expect(warningsOf(kk, () => expect(drawnFinger(kk, bend).volume()).toBeGreaterThan(15000))).toEqual([]);
  // A pose changes amounts alone, so a drag follows it.
  const shape = (wrist) => fingerDetail(wrist).map(({ depth, height, ...rest }) => rest);
  expect(shape(60)).toEqual(shape(0));
  expect(fingerDetail(30).find((s) => s.name === "inside").depth).toBeCloseTo(0.18, 12);
  expect(fingerDetail(60).find((s) => s.name === "inside").depth).toBe(0);
  // `from` ignores the coordinate along it: any y draws the same body.
  const box = (y) => k.subdiv(stalk(k.cage), { detail: [{ kind: "panel", from: "+y", height: 2, path: [[-3, y, 50], [3, y, 50], [3, y, 56], [-3, y, 56]] }] }).boundingBox();
  expect(box(0)).toEqual(box(-40));
  expect(box(0).max[1]).toBeGreaterThan(k.subdiv(stalk(k.cage)).boundingBox().max[1] + 1);
  expect(box(0).min[1]).toBe(k.subdiv(stalk(k.cage)).boundingBox().min[1]);
});

test("every stroke in the guide's examples keeps the proportions the guide states", () => {
  const text = drawing().replace(/\s+/g, " ");
  expect(text).toContain("depth about a tenth of the width for skin, a quarter for a sharp crease, never over a third");
  expect(text).toContain("height about a twentieth of the width, never over a fifth");
  // fingerDetail is the only example with strokes; one added elsewhere belongs in this test.
  expect(fences("js").filter((block) => /kind: "(fold|soft)"/.test(block))).toEqual(fences("js", drawing()));
  for (const wrist of [0, 30, 60]) for (const s of scope.fingerDetail(wrist)) {
    if (s.kind === "fold") expect(s.depth / s.width, s.name).toBeLessThanOrEqual(1 / 4);
    if (s.kind === "soft") expect(Math.abs(s.height) / s.width, s.name).toBeLessThanOrEqual(1 / 5);
  }
});

test("a panel at height 0 still hides the folds inside it, and soft strokes still lift it", () => {
  expect(drawing().replace(/\s+/g, " ")).toContain("A panel at 0 is flat but still hides the folds inside it");
  const volume = (...detail) => k.subdiv(scope.stalk(k.cage), { detail }).volume();
  const fold = (depth) => ({ kind: "fold", from: "+y", width: 3, depth, path: [[-2, 0, 50], [2, 0, 50]] });
  const patch = { kind: "panel", from: "+y", height: 0, path: [[-5, 0, 45], [5, 0, 45], [5, 0, 55], [-5, 0, 55]] };
  const pad = (height) => ({ kind: "soft", from: "+y", width: 5, height, path: [[-1, 0, 50], [1, 0, 50]] });
  expect(volume(fold(0), patch) - volume(fold(0.6), patch)).toBeCloseTo(0, 3);
  expect(volume(fold(0)) - volume(fold(0.6))).toBeGreaterThan(0.5);
  expect(volume(pad(0.6), patch) - volume(pad(0), patch)).toBeGreaterThan(1);
});

test("every message stroke-read.js can throw finds its ERROR-PATTERNS.md entry", () => {
  const cage = (segs = [1, 1, 1]) => k.cage({ box: { size: [9, 9, 9], segs } });
  const creased = cage(); creased.crease("+z:0,0");
  const path = [[0, 0, 9], [1, 0, 9], [1, 1, 9]];
  const fold = { kind: "fold", path, width: 1, depth: 0.1 }, panel = { kind: "panel", path, height: 1 };
  const refused = {
    "subdiv-options-not-an-object": [[fold], "fold"],
    "subdiv-options-unknown-key": [{ details: [fold] }],
    "subdiv-detail-not-a-list": [{ detail: fold }, { detail: Array(501).fill(fold) }],
    "subdiv-on-without-detail": [{ on: cage() }],
    "subdiv-on-not-a-cage": [{ on: cage().snapshot(), detail: [fold] }],
    "subdiv-strokes-on-mismatch": [{ on: creased, detail: [fold] }, { on: cage([2, 1, 1]), detail: [fold] }],
    "subdiv-stroke-malformed": [
      7, { path }, { ...fold, kind: "x" }, { ...fold, edge: 1 }, { ...fold, width: undefined }, { ...fold, name: "" },
      { ...fold, name: "lip", depth: -1 }, { ...fold, path: "x" }, { ...fold, path: [path[0]] }, { ...fold, path: [path[0], [1, 2]] },
      { ...fold, path: [path[0], path[0]] }, { ...panel, path: [...path, path[0]] }, { ...fold, from: "up" },
    ].map((stroke) => ({ detail: [stroke] })),
  };
  const messages = [];
  for (const [id, options] of Object.entries(refused)) for (const o of options) {
    const message = messageOf(() => k.subdiv(cage(), o));
    expect(matchPattern(message)?.id, message).toBe(id);
    messages.push(message);
  }
  // One trigger above for each place the reader refuses, so a new message fails here.
  const source = read("../src/framework/geometry/subdiv/stroke-read.js");
  const sites = [...source.matchAll(/\b(?:fail|bad)\((?=["'`])/g)].length;
  expect(new Set(messages).size).toBe(sites - 1);   // less `bad` itself, which calls fail
});

test("a cage's mirror does not mirror its strokes, as the guide says", () => {
  expect(drawing().replace(/\s+/g, " ")).toContain("`mirror` does not mirror strokes");
  const c = k.cage({ box: { size: [20, 20, 20], segs: [2, 2, 2] }, mirror: "xz" });
  const b = k.subdiv(c, { detail: [{ kind: "soft", from: "+y", width: 6, height: 2, path: [[-3, 0, 0], [3, 0, 0]] }] }).boundingBox();
  expect(b.max[1]).toBeGreaterThan(11);
  expect(b.min[1]).toBeCloseTo(-10, 3);
});

test("the drawing section's quoted messages are the code's own, and ERROR-PATTERNS.md finds each", async () => {
  const { stalk } = scope, print = await bootPrint();
  const fold = (more) => ({ kind: "fold", name: "groove", from: "+y", width: 1, depth: 0.5, path: [[-4, 0, 50], [4, 0, 50]], ...more });
  const nail = { kind: "panel", name: "nail", from: "+y", height: 0.3, path: [[-10, 0, 65], [3, 0, 65], [3, 0, 70], [-3, 0, 70]] };
  const [leftOut] = warningsOf(k, () => k.subdiv(stalk(k.cage), { detail: [nail] }));
  const [eased] = warningsOf(k, () => k.subdiv(stalk(k.cage), { detail: [fold({ depth: 14 })] }));
  expect(fences("text", drawing())[0].trim().split("\n")).toEqual([leftOut, eased]);
  const malformed = messageOf(() => k.subdiv(stalk(k.cage), { detail: [fold(), fold(), { ...nail, height: "tall" }] }));
  expect(malformed.startsWith(/`(subdiv: detail\[2\][^`…]*) …`/.exec(drawing())[1])).toBe(true);
  const other = messageOf(() => k.subdiv(stalk(k.cage), { on: k.cage({ box: { size: [9, 9, 9] } }), detail: [fold()] }));
  const [coarse] = warningsOf(print, () => print.subdiv(stalk(print.cage), { detail: [fold({ width: 0.01 })] }));
  const posed = (kk) => { const c = stalk(kk.cage); c.skin(limb("a", { at: [0, 0, 25], joints: ["j"], lengths: [50], r: [15, 15], toward: [0, 0, 1], bendToward: [0, -1, 0] }).pose({})); return kk.subdiv(c, { detail: [fold()] }); };
  const needOn = lintPart({ meta: { title: "t" }, parameters: [], defaults: {}, views: { v: { label: "V" } }, parts: { a: { label: "A", views: ["v"], build: posed } } })
    .warnings.find((f) => f.rule === "subdiv-strokes-need-on").message;
  const step = /"(subdiv: k\.subdiv with detail has no exact surface)"/.exec(read("../src/framework/geometry/occt-backend.js"))[1];
  for (const [message, id] of [
    [malformed, "subdiv-stroke-malformed"], [other, "subdiv-strokes-on-mismatch"], [needOn, "subdiv-strokes-need-on"],
    [leftOut, "subdiv-stroke-left-out"], [eased, "subdiv-strokes-eased"], [coarse, "subdiv-strokes-coarse"],
    [`subdiv: a folds through itself${FINER_ONLY}`, "subdiv-strokes-finer-crossing"], [step, "subdiv-strokes-step-mesh"],
  ]) expect(matchPattern(message)?.id, message).toBe(id);
});

test("the backend section's subdiv messages are the code's own", () => {
  const backend = section("Backend: Manifold only");
  expect(backend).toContain("`subdiv: OCCT cannot build k.subdiv (it is mesh-native)`");
  expect(read("../src/framework/geometry/occt-backend.js")).toContain('IMPLICIT_ON_OCCT.replace(/^implicit:/, "subdiv:").replaceAll("k.implicit", "k.subdiv")');
  const fallback = /no\s+subdivision engine throws\s+`([^`]+)`/.exec(backend)[1];
  expect(() => finishKernel({}).subdiv(k.cage({ box: { size: [1, 1, 1] } }))).toThrow(fallback);
  expect(finishKernel({}).cage({ box: { size: [2, 2, 2] } }).centroid("+z:0,0")).toEqual([0, 0, 1]);
});

test("the guide joins a cage and a tree with a blend, not only a sharp seam", () => {
  expect(guide).not.toMatch(/Do not plan on a smooth join between a cage and a tree/);
  const when = section("When a cage, and when an implicit tree", "###");
  expect(when.replace(/\s+/g, " ")).toContain("put both in one tree as `solid` leaves under a `union` with `k`");
  // The cage-on-a-post example is in that section, and it blends a k.subdiv body.
  expect(fences("js", when).join("")).toMatch(/k\.subdiv\([\s\S]*kind: "union", k: 4/);
});

test("types/organic.d.ts says the goo helpers damp every blend, as they do", () => {
  const dts = readFileSync(fileURLToPath(new URL("../types/organic.d.ts", import.meta.url)), "utf8");
  // The doc comment just above a helper's declaration, unwrapped.
  const comment = (name) => {
    const end = dts.indexOf(`export declare function ${name}(`);
    expect(end, name).toBeGreaterThan(-1);
    return dts.slice(dts.lastIndexOf("/**", end), end).replace(/\n \* ?/g, " ");
  };
  expect(comment("gooSection")).toContain("in one damped union");
  expect(comment("goo")).toContain("in a second damped union of width `fillet`");
  expect(dts.replace(/\n \* ?/g, " ")).not.toMatch(/not damped|plain blended/);
  const tube = { kind: "tube", points: [[0, 0, 0], [0, 0, 10], [0, 0, 20]], r: [3, 3, 3] }, ball = { kind: "sphere", r: 2 };
  expect(organic.gooSection(tube, { shape: "ribbon" }).damped).toBe(true);
  const g = organic.goo({ melt: [ball], crisp: [ball] });
  expect([g.damped, g.children[0].damped]).toEqual([true, true]);
});
