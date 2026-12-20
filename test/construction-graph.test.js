import { readFileSync } from "node:fs";
import { sourceIndex, sourceLinks } from "../src/framework/construction/source-map.js";
import { test, expect, beforeAll } from "vitest";
import { bootManifoldKernel } from "../src/testing.js";
import { recordConstruction } from "../src/framework/construction/record.js";
import { meshVolume } from "../src/framework/oracle/mesh.js";
import { handle } from "../src/framework/jobs.js";
import spacer from "../src/parts/demo.js";
import bracket from "../src/parts/bracket.js";
import gearbox from "../src/parts/gearbox.js";
import { graphSignature } from "../src/framework/construction/signature.js";
import { previewCache } from "../src/framework/construction/preview.js";
import { profileGeometry } from "../src/framework/construction/scene.js";

let kernel;
beforeAll(async () => { kernel = await bootManifoldKernel(); });

test("the selected output follows just its live branches, even with cached repeated calls", () => {
  const build = k => {
    k.cylinder({ d: 20, h: 5 });
    const a = k.cylinder({ d: 3, h: 5 });
    const b = k.cylinder({ d: 3, h: 5 });
    return k.union([a, b.translate([5,0,0]), a.translate([10,0,0])]);
  };
  const { solid, graph } = recordConstruction(kernel, build);
  expect(graph.nodes.map(n => n.id)).toEqual([2,3,4,5,6]);
  expect(graph.nodes.map(n => n.inputs.map(i => i.id))).toEqual([[],[],[3],[2],[2,4,5]]);
  expect(solid.toMesh().positions).toEqual(build(kernel).toMesh().positions);
});

async function inspect(part,name,params={}) {
  const replies = [];
  await handle(kernel, part, {type:"construction-graph", name, jobId:"graph-1", params:{...part.defaults,...params},view:Object.keys(part.views)[0]}, m => replies.push(m));
  const reply = replies.at(-1);
  expect(reply.type,reply.message).toBe("construction-graph");
  expect(reply.jobId).toBe("graph-1");
  const {graph} = structuredClone(reply);
  expect(graph.nodes.at(-1).id).toBe(graph.output);
  const seen = new Set();
  for (const n of graph.nodes) {
    for (const i of n.inputs) expect(seen.has(i.id)).toBe(true);
    seen.add(n.id);
  }
  return graph.nodes;
}
test("flange switches the union branch and the cut keeps its tool", async () => {
  expect((await inspect(spacer,"spacer")).map(n=>n.op)).toEqual(["cylinder","cylinder","at","cut"]);
  const nodes = await inspect(spacer,"spacer",{flange_d:16});
  expect(nodes.at(-1).inputs).toEqual([{id:3,role:"body"},{id:5,role:"tool"}]);
  expect(nodes[2].op).toBe("union");
});
test("nested profile arguments link 2D booleans to extrusion", async () => {
  const nodes = await inspect(bracket,"bracket",{clip:1,clearance:.1});
  expect(nodes.map(n=>n.op)).toEqual(["shape2d","shape2d","union","shape2d","intersect","cutAll","shape2d","cut","offset","extrude"]);
  expect(nodes.at(-1).inputs).toEqual([{id:9,role:"profile"}]);
});
test("gearbox builds have independent outputs without placement", async () => {
  for (const name of Object.keys(gearbox.parts)) {
    const nodes = await inspect(gearbox,name);
    expect(nodes.at(-1).op).toBe(name.startsWith("gear")?"translate":"union");
  }
});


async function preview(part, name, params, id, signature) {
  const replies = [];
  await handle(kernel,part,{type:"construction-preview",jobId:"graph-preview-2",name,params,
    view:Object.keys(part.views)[0],target:{id,signature}}, (msg, transfer) => {
    replies.push(structuredClone(msg, { transfer }));
  });
  const reply = replies.at(-1);
  expect(reply.jobId).toBe("graph-preview-2");
  return reply;
}

test("preview follows the requested spacer operation and rejects a changed graph", async () => {
  const params = {...spacer.defaults, flange_d:16};
  const nodes = await inspect(spacer,"spacer",params);
  const signature = graphSignature({nodes,output:6});
  for (const id of [1,2,3,4,5,6]) {
    const reply = await preview(spacer,"spacer",params,id,signature);
    expect(reply.type,reply.message).toBe("construction-preview");
    const {positions} = reply.preview;
    const zs = positions.filter((_,i)=>i%3===2);
    expect(Math.min(...zs)).toBe(id === 5 ? -2 : 0);
    expect(Math.max(...zs)).toBe([0,10,2,10,14,12,10][id]);
    if (id === 6) {
      const [tool] = reply.preview.ghosts;
      const toolZ = tool.positions.filter((_,i)=>i%3===2);
      expect([Math.min(...toolZ), Math.max(...toolZ)]).toEqual([-2,12]);
    }
    if (id === 3) {
      const ref = kernel.cylinder({d:8,h:10}).union(kernel.cylinder({d:16,h:2}));
      const mesh = ref.toMesh();
      expect(positions).toEqual(mesh.positions);
      expect(meshVolume(positions,reply.preview.indices)).toBeCloseTo(meshVolume(mesh.positions,mesh.indices));
    }
  }
  const stale = await preview(spacer,"spacer",spacer.defaults,3,signature);
  expect(stale.type).toBe("error");
  expect(stale.message).toMatch(/changed/);
});

test("flat bracket retains the centre opening and has zero thickness", async () => {
  const nodes = await inspect(bracket,"bracket");
  const signature = graphSignature({nodes,output:nodes.at(-1).id});
  const { preview: data } = await preview(bracket,"bracket",bracket.defaults,nodes.at(-2).id,signature);
  expect(data.ghosts).toHaveLength(1);
  const batch = await preview(bracket,"bracket",bracket.defaults,nodes.find(n=>n.op==="cutAll").id,signature);
  expect(batch.preview.ghosts).toHaveLength(4);
  expect(data.regions[0].length).toBeGreaterThan(1);
  const {geometry,edges} = profileGeometry(data.regions);
  geometry.computeBoundingBox();
  expect(geometry.boundingBox.min.z).toBe(0);
  expect(geometry.boundingBox.max.z).toBe(0);
  expect(edges.length).toBeGreaterThan(0);
  expect(geometry.index.count).toBeGreaterThan(0);
  geometry.dispose();
});

test("empty profiles and disconnected islands remain distinct", () => {
  const profile = k => k.shape2d([[0,0],[1,0],[1,1],[0,1]]);
  for (const [op,count] of [["union",2],["intersect",0]]) {
    const build = k => { const a = profile(k); return a[op](a.translate([4,0])); };
    const {graph} = recordConstruction(kernel,build);
    const {preview} = recordConstruction(kernel,build,{}, {},{id:graph.output,signature:graphSignature(graph)});
    expect(preview.regions.length).toBe(count);
  }
});

test("preview cache evicts by byte budget and recency", () => {
  const cache = previewCache(16);
  const entry = {regions:[[new Float64Array(1)]]};
  cache.put(1,entry); cache.put(2,entry);
  cache.get(1);
  cache.put(3,entry);
  expect(cache.get(2)).toBeUndefined();
  expect(cache.get(1)).toBe(entry);
  cache.put(4,{positions:new Float32Array(8)});
  expect(cache.get(4)).toBeUndefined();
  cache.put(5,{positions:new Float32Array(2),ghosts:[{positions:new Float32Array(3)}]});
  expect(cache.get(5)).toBeUndefined();
  cache.clear();
  expect(cache.get(1)).toBeUndefined();
});

test("each gear exposes its actual outer tooth polygon before extrusion", async () => {
  for (const [name, teeth] of [["gear1",20],["gear2",30],["gear3",40]]) {
    const nodes = await inspect(gearbox,name);
    expect(nodes.map(n=>n.op)).toEqual(["outline","extrude","translate"]);
    const [outline, extrude] = nodes;
    expect(outline.label).toBe("Gear outline");
    expect(outline.args[0]).toMatchObject({teeth,points:teeth*6});
    expect(extrude.inputs).toEqual([{role:"outer",id:outline.id}]);
    const signature = graphSignature({output:nodes.at(-1).id,nodes});
    const reply = await preview(gearbox,name,gearbox.defaults,outline.id,signature);
    const {regions} = reply.preview;
    expect(regions).toHaveLength(1);
    expect(regions[0]).toHaveLength(1);
    expect(regions[0][0]).toHaveLength(12*teeth);
    expect(Math.hypot(...regions[0][0].slice(0,2))).toBeCloseTo(teeth-2.5);
  }
});

test("operation reads distinguish the spacer cylinders even at equal dimensions", async () => {
  const [body, tool] = await inspect(spacer, "spacer", { od: 10, bore: 9.8 });
  expect(body.parameterKeys).toEqual(["od", "h"]);
  expect(tool.parameterKeys).toEqual(["bore", "h"]);
  expect(tool.derivedKeys).toEqual(["boreR", "cutH"]);
  expect(tool.derivedValues).toEqual({ boreR: 5, cutH: 14 });
  const { graph } = recordConstruction(kernel, (k, p) => k.cylinder({d: p.od, h: 10}), { od: 10, height: 10 });
  expect(graph.nodes[0].parameterKeys).toEqual(["od"]);
});

test("prepared profiles, offsets and extrusion have local dependencies, placement stays out", async () => {
  const nodes = await inspect(bracket,"bracket",{clearance:.2});
  expect(nodes[0].parameterKeys).toEqual(["span","bar","corner"]);
  expect(nodes.find(n => n.op === "cutAll").parameterKeys).toEqual(expect.arrayContaining(["span","inset","hole_d"]));
  expect(nodes.at(-2).parameterKeys).toEqual(["clearance"]);
  expect(nodes.at(-1).parameterKeys).toEqual(["thickness"]);
  for (const node of await inspect(gearbox,"gear2")) expect(node.parameterKeys).toEqual([]);
});

test("source links follow active calls through branches, loops, helpers and chains", async () => {
  for (const [file, part, name, params] of [
    ["demo",spacer,"spacer",{}], ["demo",spacer,"spacer",{flange_d:16}],
    ["bracket",bracket,"bracket",{}], ["bracket",bracket,"bracket",{clip:1,clearance:.1}],
    ...Object.keys(gearbox.parts).map(name => ["gearbox",gearbox,name,{}]),
  ]) {
    const source = readFileSync(new URL("../src/parts/" + file + ".js",import.meta.url),"utf8");
    const nodes = await inspect(part,name,params);
    const links = sourceLinks(sourceIndex(source)(name), nodes);
    const snippets = nodes.map(node => {
      const start = links.get(node.id);
      expect(start, name + " #" + node.id + " " + node.op).toBeDefined();
      const line = source.slice(start).split("\n")[0];
      expect(line.startsWith((node.op === "outline" ? "namedOutline" : node.op) + "(")).toBe(true);
      return line;
    });
    if (file === "demo") {
      expect(snippets[0]).toContain("p.od");
      expect(snippets.at(-3)).toContain("d.boreR");
    }
    if (file === "bracket") {
      expect(snippets[0]).toContain("p.span, p.bar");
      expect(snippets[1]).toContain("p.bar, p.span");
      expect(snippets.at(params.clearance ? -4 : -3)).toContain("p.center_d");
    }
    if (name === "plate") expect(new Set(links.values()).size).toBe(4);
  }
});

test("indistinguishable conditional calls and other components stay unlinked", () => {
  const source = "export default { parts: { a: { build: (k,p) => p.on ? k.box(1) : k.box(2) }, b: { build: k => k.box(3) } } }";
  const index = sourceIndex(source);
  const nodes = [{id:1,op:"box"}];
  expect(sourceLinks(index("a"),nodes).size).toBe(0);
  expect(sourceLinks(index("b"),nodes).get(1)).toBe(source.indexOf("box(3)"));
});
