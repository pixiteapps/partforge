import { graphSignature } from "../src/framework/construction/signature.js";
import { expect, test } from "vitest";
import { bootOcctKernel } from "../src/testing.js";
import { recordConstruction } from "../src/framework/construction/record.js";
import spacer from "../src/parts/demo.js";

test("OCCT preserves the spacer geometry and exposes the same construction", async () => {
  const k = await bootOcctKernel();
  const p = {...spacer.defaults,flange_d:16};
  const build = spacer.parts.spacer.build;
  const {solid, graph} = recordConstruction(k,build,p,spacer.derive(p));
  expect(graph.nodes.map(n=>n.op)).toEqual(["cylinder","cylinder","union","cylinder","at","cut"]);
  expect(solid.toMesh().positions).toEqual(build(k,p,spacer.derive(p)).toMesh().positions);
  const {preview} = recordConstruction(k,build,p,spacer.derive(p),{id:3,signature:graphSignature(graph)});
  const reference = k.cylinder({d:8,h:10}).union(k.cylinder({d:16,h:2})).toMesh();
  expect(preview.positions).toEqual(reference.positions);
  expect(preview.indices).toEqual(reference.indices);
  const cut = recordConstruction(k,build,p,spacer.derive(p),{id:6,signature:graphSignature(graph)});
  expect(cut.preview.ghosts[0].positions).toEqual(k.cylinder({r:1.8,h:14}).at([0,0,-2]).toMesh().positions);
  k.cleanup?.();
});

test("OCCT previews a revolved section without changing the solid", async () => {
  const k = await bootOcctKernel();
  try {
    const build = k => k.revolve({profile:[[0,0],[12,0],[12,5],[0,5]]});
    const {graph,solid}=recordConstruction(k,build);
    expect(graph.nodes.map(n=>n.op)).toEqual(["profile","revolve"]);
    expect(solid.toMesh().positions).toEqual(build(k).toMesh().positions);
    const {preview}=recordConstruction(k,build,{},{},{id:graph.output,signature:graphSignature(graph)});
    expect(preview.overlays[0].degrees).toBe(360);
    expect(preview.overlays[0].regions[0][0]).toHaveLength(8);
  } finally { k.cleanup?.(); }
});

test("OCCT feature boundaries preserve exact build results", async () => {
  const k = await bootOcctKernel();
  try {
    const body = k => k.box({size:[8,8,2]}).cut(k.cylinder({d:3,h:4}));
    const {graph,solid}=recordConstruction(k,k=>k.feature("Plate",()=>body(k)));
    expect(graph.features[0].output).toBe(graph.output);
    expect(solid.toMesh().positions).toEqual(body(k).toMesh().positions);
  } finally { k.cleanup?.(); }
});

test("OCCT side extrusion keeps the same local profile and exact placement", async () => {
  const k = await bootOcctKernel();
  try {
    const opts = { profile: [[1, 2], [4, 2], [1, 6]], h: 7 };
    const { graph, solid } = recordConstruction(k, k => k.extrude({ ...opts, plane: "YZ", offset: -5 }));
    expect(graph.nodes.map(n => n.op)).toEqual(["profile", "extrude"]);
    const manual = k.extrude(opts).rotateX(90).rotateZ(90).at([-5, 0, 0]);
    expect(solid.toMesh().positions).toEqual(manual.toMesh().positions);
  } finally { k.cleanup?.(); }
});
