import { expect, test } from "vitest";
import { unzipSync, strFromU8 } from "fflate";
import { meshTo3MF } from "../../src/framework/geometry/threemf.js";

test("meshTo3MF packages each part's mesh into a valid 3MF (OPC zip)", () => {
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]); // 4 verts
  const indices = new Uint32Array([0, 1, 2, 0, 1, 3]); // 2 triangles
  const buf = meshTo3MF([{ name: "thing", positions, indices }]);

  const files = unzipSync(new Uint8Array(buf));
  expect(Object.keys(files)).toEqual(
    expect.arrayContaining(["[Content_Types].xml", "_rels/.rels", "3D/3dmodel.model"])
  );
  const model = strFromU8(files["3D/3dmodel.model"]);
  expect(model).toContain('unit="millimeter"');
  expect(model).toContain('name="thing"');
  expect((model.match(/<vertex /g) || []).length).toBe(4);
  expect((model.match(/<triangle /g) || []).length).toBe(2);
  expect((model.match(/<item /g) || []).length).toBe(1);
});

// Parse the emitted model back into vertices + triangles, then count how many
// undirected edges are NOT shared by exactly two triangles. A closed solid has
// zero; this is the check a slicer performs when it reports "non-manifold edges".
function auditModel(model) {
  const verts = [...model.matchAll(/<vertex x="([^"]+)" y="([^"]+)" z="([^"]+)"\/>/g)]
    .map((m) => `${m[1]},${m[2]},${m[3]}`);
  const tris = [...model.matchAll(/<triangle v1="(\d+)" v2="(\d+)" v3="(\d+)"\/>/g)]
    .map((m) => [+m[1], +m[2], +m[3]]);
  const edges = new Map();
  for (const t of tris)
    for (let k = 0; k < 3; k++) {
      const a = t[k], b = t[(k + 1) % 3];
      const key = a < b ? `${a}|${b}` : `${b}|${a}`;
      edges.set(key, (edges.get(key) || 0) + 1);
    }
  return {
    verts: verts.length,
    uniquePositions: new Set(verts).size,
    tris: tris.length,
    nonManifoldEdges: [...edges.values()].filter((n) => n !== 2).length,
  };
}

test("meshTo3MF welds coincident vertices so shared edges are manifold", () => {
  // Two triangles forming a square, meshed the way the OCCT backend meshes two
  // adjacent B-rep faces: each triangle carries its OWN copy of the shared edge's
  // vertices, so nothing is shared by index even though the positions coincide.
  const positions = new Float32Array([
    0, 0, 0, 1, 0, 0, 1, 1, 0, // tri A
    0, 0, 0, 1, 1, 0, 0, 1, 0, // tri B — verts 0 and 1 duplicate A's 0 and 2
  ]);
  const indices = new Uint32Array([0, 1, 2, 3, 4, 5]);
  const model = strFromU8(unzipSync(new Uint8Array(meshTo3MF([{ name: "square", positions, indices }])))["3D/3dmodel.model"]);

  const audit = auditModel(model);
  expect(audit.verts).toBe(4); // 6 written verts weld down to 4 distinct corners
  expect(audit.tris).toBe(2); // both triangles survive
  // The diagonal is now shared by both triangles; only the 4 outer edges are
  // boundary edges (this is an open square, not a solid).
  expect(audit.nonManifoldEdges).toBe(4);
});

test("meshTo3MF drops triangles that weld to zero area", () => {
  // The third vertex is a separate copy of the first, at the same position, so
  // once welded this triangle has a repeated corner and must not reach the file.
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 0, 0]);
  const model = strFromU8(unzipSync(new Uint8Array(
    meshTo3MF([{ name: "sliver", positions, indices: new Uint32Array([0, 1, 2]) }])
  ))["3D/3dmodel.model"]);
  expect((model.match(/<triangle /g) || []).length).toBe(0);
  expect((model.match(/<vertex /g) || []).length).toBe(0); // and no orphan vertices
});

test("meshTo3MF bundles multiple parts as separate objects in one file", () => {
  const tri = { positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), indices: new Uint32Array([0, 1, 2]) };
  const buf = meshTo3MF([{ name: "a", ...tri }, { name: "b", ...tri }]);
  const model = strFromU8(unzipSync(new Uint8Array(buf))["3D/3dmodel.model"]);
  expect((model.match(/<object /g) || []).length).toBe(2);
  expect((model.match(/<item /g) || []).length).toBe(2);
  expect(model).toContain('name="a"');
  expect(model).toContain('name="b"');
});

const tri = () => ({ positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]), indices: new Uint32Array([0, 1, 2, 0, 1, 3, 0, 2, 3, 1, 2, 3]) });
const modelOf = (buf) => strFromU8(unzipSync(new Uint8Array(buf))["3D/3dmodel.model"]);

test("meshTo3MF without colours is byte-for-byte unchanged", () => {
  const a = meshTo3MF([{ name: "a", ...tri() }]);
  const b = meshTo3MF([{ name: "a", ...tri(), color: null }]);
  expect(modelOf(b)).toBe(modelOf(a));
  expect(modelOf(a)).not.toContain("colorgroup");
  expect(modelOf(a)).not.toContain("xmlns:m");
  expect(Object.keys(unzipSync(new Uint8Array(a)))).toEqual(["[Content_Types].xml", "_rels/.rels", "3D/3dmodel.model"]);
});

// OrcaSlicer matches the literal tag names "m:colorgroup" and "m:color", keeps
// ONE colour per group and ignores pindex, so each distinct colour is its own
// group and every object cites pindex 0. Bambu Studio reads the same tags.
test("meshTo3MF writes one m:colorgroup per distinct colour and points each object at its group", () => {
  const model = modelOf(meshTo3MF([
    { name: "body", ...tri(), color: 0xb3261e },
    { name: "lid", ...tri(), color: 0xffffff },
    { name: "pin", ...tri(), color: 0xb3261e },
  ]));
  expect(model).toContain('xmlns:m="http://schemas.microsoft.com/3dmanufacturing/material/2015/02"');
  expect(model).toContain('<m:colorgroup id="1000"><m:color color="#B3261EFF"/></m:colorgroup>');
  expect(model).toContain('<m:colorgroup id="1001"><m:color color="#FFFFFFFF"/></m:colorgroup>');
  expect((model.match(/<m:colorgroup /g) || []).length).toBe(2);
  expect(model).not.toContain("basematerials");
  expect(model).toMatch(/<object id="1" type="model" name="body" pid="1000" pindex="0">/);
  expect(model).toMatch(/<object id="2" type="model" name="lid" pid="1001" pindex="0">/);
  expect(model).toMatch(/<object id="3" type="model" name="pin" pid="1000" pindex="0">/);
  // Resources a slicer resolves by id must come before the objects that cite them.
  expect(model.indexOf("<m:colorgroup")).toBeLessThan(model.indexOf("<object "));
});

test("colour group ids stay clear of the object ids however many objects there are", () => {
  const parts = Array.from({ length: 1200 }, (_, i) => ({ name: `p${i}`, ...tri(), color: i % 2 ? 0x111111 : 0x222222 }));
  const model = modelOf(meshTo3MF(parts));
  const groupIds = [...model.matchAll(/<m:colorgroup id="(\d+)"/g)].map((m) => +m[1]);
  expect(groupIds).toEqual([1201, 1202]);
});

test("in a mixed export, an uncoloured object shares the first colour, so it takes filament slot 1", () => {
  const model = modelOf(meshTo3MF([{ name: "plain", ...tri() }, { name: "a", ...tri(), color: 0x123456 }, { name: "b", ...tri(), color: 0xabcdef }]));
  expect((model.match(/<m:colorgroup /g) || []).length).toBe(2);
  expect(model).toContain('<m:colorgroup id="1000"><m:color color="#123456FF"/></m:colorgroup>');
  expect(model).toMatch(/name="plain" pid="1000" pindex="0"/);
  expect(model).toMatch(/name="a" pid="1000" pindex="0"/);
  expect(model).toMatch(/name="b" pid="1001" pindex="0"/);
});

// PrusaSlicer reads no standard 3MF colour. It reads its own model config, and
// takes an object's volumes from it, so every object listed there needs a
// <volume> spanning all of its triangles (the count AFTER the weld).
test("a coloured export carries a PrusaSlicer model config with a filament slot per object", () => {
  const sliver = { positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 1, 0]), indices: new Uint32Array([0, 1, 2, 0, 1, 3]) };
  const files = unzipSync(new Uint8Array(meshTo3MF([
    { name: "body", ...tri(), color: 0xb3261e },
    { name: 'lid "A" & <B>', ...sliver, color: 0xffffff },
    { name: "plain", ...tri() },
  ])));
  expect(Object.keys(files)).toEqual(["[Content_Types].xml", "_rels/.rels", "3D/3dmodel.model", "Metadata/Slic3r_PE_model.config"]);
  expect(strFromU8(files["Metadata/Slic3r_PE_model.config"])).toBe(
    '<?xml version="1.0" encoding="UTF-8"?>\n<config>\n' +
    ' <object id="1" instances_count="1">\n' +
    '  <metadata type="object" key="name" value="body"/>\n' +
    '  <metadata type="object" key="extruder" value="1"/>\n' +
    '  <volume firstid="0" lastid="3">\n' +
    '   <metadata type="volume" key="name" value="body"/>\n' +
    '   <metadata type="volume" key="volume_type" value="ModelPart"/>\n' +
    '  </volume>\n' +
    ' </object>\n' +
    ' <object id="2" instances_count="1">\n' +
    '  <metadata type="object" key="name" value="lid &quot;A&quot; &amp; &lt;B&gt;"/>\n' +
    '  <metadata type="object" key="extruder" value="2"/>\n' +
    '  <volume firstid="0" lastid="0">\n' + // one of its two triangles welds away
    '   <metadata type="volume" key="name" value="lid &quot;A&quot; &amp; &lt;B&gt;"/>\n' +
    '   <metadata type="volume" key="volume_type" value="ModelPart"/>\n' +
    '  </volume>\n' +
    ' </object>\n' +
    ' <object id="3" instances_count="1">\n' +
    '  <metadata type="object" key="name" value="plain"/>\n' +
    '  <metadata type="object" key="extruder" value="1"/>\n' +
    '  <volume firstid="0" lastid="3">\n' +
    '   <metadata type="volume" key="name" value="plain"/>\n' +
    '   <metadata type="volume" key="volume_type" value="ModelPart"/>\n' +
    '  </volume>\n' +
    ' </object>\n' +
    '</config>\n'
  );
});

// PrusaSlicer refuses the whole file on a config volume with no triangles
// ("An empty triangle mesh found"); an object left out of the config loads the
// way it does from any other 3MF.
test("an object with no surviving triangles is left out of the PrusaSlicer config", () => {
  const empty = { positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 0, 0]), indices: new Uint32Array([0, 1, 2]) };
  const config = strFromU8(unzipSync(new Uint8Array(meshTo3MF([{ name: "gone", ...empty, color: 0x111111 }, { name: "kept", ...tri(), color: 0x222222 }])))["Metadata/Slic3r_PE_model.config"]);
  expect(config).not.toContain('<object id="1"');
  expect(config).toContain('<object id="2" instances_count="1">');
  expect(config).toContain('key="extruder" value="2"');
});

// Feedback #244: the model used to be one joined string, and a ~7.7M-triangle
// print mesh is past V8's string limit ("Invalid string length"). The writer
// now streams the XML in chunks; this grid writes several chunks' worth and
// checks the document arrives whole and in order.
test("meshTo3MF streams a model larger than one chunk without losing or reordering anything", () => {
  const n = 200; // (n+1)² vertices, 2n² triangles: ~80k triangles, ~7 MB of XML
  const positions = new Float32Array((n + 1) * (n + 1) * 3);
  for (let y = 0, k = 0; y <= n; y++)
    for (let x = 0; x <= n; x++, k += 3) { positions[k] = x; positions[k + 1] = y; positions[k + 2] = 0; }
  const indices = new Uint32Array(n * n * 6);
  for (let y = 0, k = 0; y < n; y++)
    for (let x = 0; x < n; x++, k += 6) {
      const a = y * (n + 1) + x, b = a + 1, c = a + n + 1, d = c + 1;
      indices.set([a, b, d, a, d, c], k);
    }
  const model = modelOf(meshTo3MF([{ name: "grid", positions, indices }, { name: "tail", ...tri() }]));
  expect(model.length).toBeGreaterThan(3 * (1 << 20));
  expect(model.startsWith('<?xml version="1.0" encoding="UTF-8"?><model ')).toBe(true);
  expect(model.endsWith('<item objectid="1"/><item objectid="2"/></build></model>')).toBe(true);
  expect((model.match(/<vertex /g) || []).length).toBe((n + 1) * (n + 1) + 4);
  expect((model.match(/<triangle /g) || []).length).toBe(2 * n * n + 4);
  const triangles = [...model.matchAll(/<triangle v1="(\d+)" v2="(\d+)" v3="(\d+)"\/>/g)];
  expect(triangles.at(2 * n * n - 1).slice(1).map(Number).every((v) => v < (n + 1) * (n + 1))).toBe(true);
});

test("meshTo3MF keeps vertices a fraction of a micron apart distinct", () => {
  // A sliver left by a boolean: two corners 0.2 µm apart. Rounding them together
  // would leave the faces around them sharing an edge three ways (feedback #296),
  // so the weld keeps them apart and each is written so it reads back as itself.
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 1.0000002, 0, 0]);
  const model = strFromU8(unzipSync(new Uint8Array(
    meshTo3MF([{ name: "sliver", positions, indices: new Uint32Array([0, 1, 2, 0, 3, 2]) }])
  ))["3D/3dmodel.model"]);
  const xs = [...model.matchAll(/<vertex x="([^"]+)"/g)].map((m) => Math.fround(Number(m[1])));
  expect(xs).toEqual([0, 1, 0, Math.fround(1.0000002)]);
});

test("meshTo3MF writes coordinates short when they sit on the 0.1 µm grid", () => {
  const positions = new Float32Array([-0, 12.5, 3.3, 1, 0, 0, 0, 1, 0]);
  const model = strFromU8(unzipSync(new Uint8Array(
    meshTo3MF([{ name: "short", positions, indices: new Uint32Array([0, 1, 2]) }])
  ))["3D/3dmodel.model"]);
  expect(model).toContain('<vertex x="0" y="12.5" z="3.3"/>');
});

// A group is the pieces of one multi-colour print. Bambu Studio and OrcaSlicer
// open the group as ONE object with a part per piece; PrusaSlicer offers that or
// every piece as its own object, in place, each on its slot.
const grouped = () => meshTo3MF([
  { name: "wing_base", ...tri(), color: 0x2b1a10, group: "wing" },
  { name: "body", ...tri(), color: 0x1c1410 },
  { name: 'wing "orange" & <co>', ...tri(), color: 0xe8590c, group: "wing" },
]);

test("a group is one build item: a components object over its pieces' meshes", () => {
  const files = unzipSync(new Uint8Array(grouped()));
  const xml = strFromU8(files["3D/3dmodel.model"]);
  expect((xml.match(/<object /g) || []).length).toBe(4);
  expect(xml).toContain('<object id="4" type="model" name="wing"><components><component objectid="1"/><component objectid="3"/></components></object>');
  // The group stands where its first piece does in the build order; its pieces are not items of their own.
  expect(xml).toContain('<build><item objectid="4"/><item objectid="2"/></build>');
  // Every mesh object still cites its own colour group.
  expect(xml).toContain('<object id="1" type="model" name="wing_base" pid="1000" pindex="0">');
  expect(xml).toContain('<object id="3" type="model" name="wing &quot;orange&quot; &amp; &lt;co&gt;" pid="1002" pindex="0">');
  // The components object comes after every mesh it names.
  expect(xml.indexOf('<object id="4"')).toBeGreaterThan(xml.indexOf('<object id="3"'));
});

// The entry name carries a backslash: OrcaSlicer reads it all the same, and the
// Bambu Studio app, which looks the name up with "/", does not take the file for
// one of its own projects. A file it does take for one opens all grey (feedback #307).
const MODEL_CONFIG = "Metadata\\model_settings.config";

test("a grouped export carries a model config naming each part's filament slot, under a name Bambu Studio does not take for a project", () => {
  const files = unzipSync(new Uint8Array(grouped()));
  expect(Object.keys(files)).toEqual(["[Content_Types].xml", "_rels/.rels", "3D/3dmodel.model", "Metadata/Slic3r_PE_model.config", MODEL_CONFIG]);
  expect(MODEL_CONFIG).toHaveLength("Metadata/model_settings.config".length);
  expect(Object.keys(files)).not.toContain("Metadata/model_settings.config");
  expect(Object.keys(files)).not.toContain("Metadata/project_settings.config");
  // Nothing in the model says the file came from Bambu Studio.
  expect(strFromU8(files["3D/3dmodel.model"])).not.toMatch(/BambuStudio|<metadata/);
  expect(strFromU8(files[MODEL_CONFIG])).toBe(
    '<?xml version="1.0" encoding="UTF-8"?>\n<config>\n' +
    ' <object id="4">\n' +
    '  <metadata key="name" value="wing"/>\n' +
    '  <metadata key="extruder" value="1"/>\n' +
    '  <part id="1" subtype="normal_part">\n' +
    '   <metadata key="name" value="wing_base"/>\n' +
    '   <metadata key="extruder" value="1"/>\n' +
    '  </part>\n' +
    '  <part id="3" subtype="normal_part">\n' +
    '   <metadata key="name" value="wing &quot;orange&quot; &amp; &lt;co&gt;"/>\n' +
    '   <metadata key="extruder" value="3"/>\n' +
    '  </part>\n' +
    ' </object>\n' +
    ' <object id="2">\n' +
    '  <metadata key="name" value="body"/>\n' +
    '  <metadata key="extruder" value="2"/>\n' +
    '  <part id="2" subtype="normal_part">\n' +
    '   <metadata key="name" value="body"/>\n' +
    '   <metadata key="extruder" value="2"/>\n' +
    '  </part>\n' +
    ' </object>\n' +
    '</config>\n'
  );
  // PrusaSlicer's config still lists the mesh objects, one slot each, and nothing for the group.
  const prusa = strFromU8(files["Metadata/Slic3r_PE_model.config"]);
  expect([...prusa.matchAll(/<object id="(\d+)"/g)].map((m) => m[1])).toEqual(["1", "2", "3"]);
});

test("a group of one piece, or with one piece left after the weld, is written as plain objects", () => {
  const empty = { positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 0, 0]), indices: new Uint32Array([0, 1, 2]) };
  const alone = unzipSync(new Uint8Array(meshTo3MF([{ name: "a", ...tri(), color: 0x111111, group: "g" }, { name: "b", ...tri(), color: 0x222222 }])));
  expect(Object.keys(alone).filter((n) => n.includes("model_settings"))).toEqual([]);
  expect(strFromU8(alone["3D/3dmodel.model"])).toContain('<build><item objectid="1"/><item objectid="2"/></build>');
  const welded = unzipSync(new Uint8Array(meshTo3MF([{ name: "a", ...tri(), color: 0x111111, group: "g" }, { name: "gone", ...empty, color: 0x222222, group: "g" }])));
  expect(Object.keys(welded).filter((n) => n.includes("model_settings"))).toEqual([]);
  expect(strFromU8(welded["3D/3dmodel.model"])).toContain('<build><item objectid="1"/><item objectid="2"/></build>');
});

test("colour group ids stay clear of the components objects too", () => {
  const parts = Array.from({ length: 999 }, (_, i) => ({ name: `p${i}`, ...tri(), color: 0x000001 + (i % 2), group: `g${i >> 1}` }));
  const xml = strFromU8(unzipSync(new Uint8Array(meshTo3MF(parts)))["3D/3dmodel.model"]);
  const objectIds = [...xml.matchAll(/<object id="(\d+)"/g)].map((m) => +m[1]);
  const groupIds = [...xml.matchAll(/<m:colorgroup id="(\d+)"/g)].map((m) => +m[1]);
  expect(Math.min(...groupIds)).toBeGreaterThan(Math.max(...objectIds));
  expect(new Set(objectIds).size).toBe(objectIds.length);
});
