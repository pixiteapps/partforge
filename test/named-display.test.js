// The part's top-level `display` map: a look by sub-part name, laid over the
// sub-part's own block (src/framework/materials/named-display.js). It must read
// everywhere the sub-part's own block reads, and it must work for sub-parts a
// loop built — the case it exists for.
import { expect, test } from "vitest";
import { strFromU8, unzipSync } from "fflate";
import { namedDisplayEntries, withNamedDisplay } from "../src/framework/materials/named-display.js";
import { encodePreviewGlb } from "../src/gltf.js";
import { cadAppearance } from "../src/framework/materials/resolve.js";
import { bootManifoldKernel } from "../src/testing.js";
import { handle } from "../src/framework/jobs.js";
import { subPartRows } from "../src/framework/sub-part-list.js";
import { lintPart } from "../src/lint.js";
import { boxSoup, readGlb } from "./helpers/preview-glb.js";

const WHITE = { color: 0xffffff };
// Sub-parts no text edit can reach: built in a loop, sharing one display constant.
const loopPart = (display) => {
  const parts = {};
  for (const i of [0, 1, 2]) {
    parts[`link${i}`] = { label: `Link ${i}`, display: WHITE, views: { all: true }, build: (k) => k.box({ min: [i * 20, 0, 0], max: [i * 20 + 10, 10, 10] }) };
  }
  return { meta: { title: "Chain" }, defaults: {}, parameters: [], parts, views: { all: { label: "All" } }, ...(display === undefined ? {} : { display }) };
};

test("a named entry is laid over the sub-part's own display; the others are untouched", () => {
  const raw = loopPart({ link1: { color: 0xb3261e, material: "abs-plastic" } });
  const part = withNamedDisplay(raw);
  expect(part.parts.link1.display).toEqual({ color: 0xb3261e, material: "abs-plastic" });
  expect(part.parts.link0).toBe(raw.parts.link0);
  expect(part.parts.link0.display).toBe(WHITE);
  expect(Object.keys(part.parts)).toEqual(["link0", "link1", "link2"]);
  expect(part.parts.link1.build).toBe(raw.parts.link1.build);
  // The author's objects are never written to.
  expect(raw.parts.link1.display).toBe(WHITE);
  expect(WHITE).toEqual({ color: 0xffffff });
});

test("a part with no usable entry is returned as it is, and the result is stable", () => {
  const plain = loopPart();
  expect(withNamedDisplay(plain)).toBe(plain);
  const empty = loopPart({ nope: { color: 1 }, link0: { opacity: 0.3 }, link1: "red" });
  expect(withNamedDisplay(empty)).toBe(empty);
  const raw = loopPart({ link0: { color: 0x112233 } });
  const once = withNamedDisplay(raw);
  expect(withNamedDisplay(raw)).toBe(once);
  expect(withNamedDisplay(once)).toBe(once);
  for (const junk of [null, undefined, 3, "part", []]) expect(withNamedDisplay(junk)).toBe(junk);
});

test("only appearance keys of declared sub-parts survive, bad values dropped", () => {
  const part = loopPart({
    link0: { color: 0x112233, opacity: 0.2, hidden: true, sheen: 1, roughness: 7 },
    link1: { color: "red", material: 5 },
    toString: { color: 1 },
    ghost: { color: 2 },
  });
  expect(namedDisplayEntries(part)).toEqual({ link0: { color: 0x112233, roughness: 1 } });
});

test("an untintable material with no colour of its own drops the sub-part's tint, as a screen pick does", () => {
  const part = withNamedDisplay(loopPart({ link0: { material: "brass" }, link1: { material: "abs-plastic" }, link2: { material: "brass", color: 0x00ff00 } }));
  expect(part.parts.link0.display).toEqual({ material: "brass" });
  expect(part.parts.link1.display).toEqual({ material: "abs-plastic", color: 0xffffff });
  expect(part.parts.link2.display).toEqual({ material: "brass", color: 0x00ff00 });
});

test("the parts list, the cached preview and a 3MF all show the named look", async () => {
  const raw = loopPart({ link1: { color: 0xb3261e } });
  const rows = subPartRows(withNamedDisplay(raw), { view: "all" });
  expect(rows.map((r) => r.color)).toEqual([0xffffff, 0xb3261e, 0xffffff]);

  const doc = await readGlb(await encodePreviewGlb({ meshes: [boxSoup("link1", [0, 0, 0], [1, 1, 1])], part: raw, view: "all" }));
  const node = doc.getRoot().listNodes().find((n) => n.getName() === "link1");
  expect(node.getExtras().partforgeDisplay).toEqual({ color: 0xb3261e });
  const want = cadAppearance({ color: 0xb3261e }).color;
  const got = node.getMesh().listPrimitives()[0].getMaterial().getBaseColorFactor();
  const lin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  expect(got[0]).toBeCloseTo(lin(((want >> 16) & 255) / 255), 4);

  const k = await bootManifoldKernel();
  const posts = [];
  await handle(k, raw, { type: "export-3mf", parts: ["link0", "link1", "link2"], params: {}, jobId: 1, view: "all" }, (m) => posts.push(m));
  const files = unzipSync(new Uint8Array(posts.find((m) => m.type === "download").data));
  const xml = Object.values(files).map((f) => strFromU8(f)).join("\n");
  expect(xml.toUpperCase()).toContain("#B3261E");
});

const warnings = (part) => lintPart(part).warnings;

test("lint: a clean map is silent, and warnings never fail the part", () => {
  const part = loopPart({ link1: { material: "abs-plastic", color: 0xb3261e, roughness: 0.3 } });
  const ids = warnings(part).map((w) => w.rule);
  for (const id of ["display-unknown-sub-part", "unknown-material", "material-key-unknown", "material-override-clamped"]) expect(ids).not.toContain(id);
  expect(lintPart(part).ok).toBe(true);
});

test("lint: a name that is not a sub-part is a warning with a suggestion", () => {
  const f = warnings(loopPart({ link9: { color: 1 }, lnk1: { color: 2 } })).filter((w) => w.rule === "display-unknown-sub-part");
  expect(f.map((w) => w.path)).toEqual(["display.link9", "display.lnk1"]);
  expect(f[1].hint).toContain("link1");
  expect(lintPart(loopPart({ link9: { color: 1 } })).ok).toBe(true);
});

test("lint: a map or an entry that is not an object is a warning", () => {
  expect(warnings(loopPart("red")).find((w) => w.rule === "display-unknown-sub-part")?.path).toBe("display");
  expect(warnings(loopPart({ link0: 0xff0000 })).find((w) => w.rule === "display-unknown-sub-part")?.path).toBe("display.link0");
});

test("lint: values in the map are checked like a sub-part's own, with the map's path", () => {
  const part = loopPart({ link0: { material: "brushed-aluminium" }, link1: { sheen: 1, opacity: 0.5 }, link2: { roughness: 7 } });
  const by = (rule) => warnings(part).filter((w) => w.rule === rule).map((w) => w.path);
  expect(by("unknown-material")).toEqual(["display.link0.material"]);
  expect(by("material-key-unknown")).toEqual(["display.link1.sheen", "display.link1.opacity"]);
  expect(by("material-override-clamped")).toEqual(["display.link2.roughness"]);
});

test("lint: a tint laid on a textured material is reported where the tint is written", () => {
  const onMap = loopPart({ link0: { material: "oak", color: 0x553311 } });
  expect(warnings(onMap).filter((w) => w.rule === "material-tint-textured").map((w) => w.path)).toEqual(["display.link0.color"]);
  // An untintable pick drops the sub-part's own tint, so there is nothing to warn about.
  expect(warnings(loopPart({ link0: { material: "oak" } })).map((w) => w.rule)).not.toContain("material-tint-textured");
});
