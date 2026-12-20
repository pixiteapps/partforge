import { test, expect } from "vitest";
import { bootManifoldKernel } from "../src/testing.js";
import { recordConstruction } from "../src/framework/construction/record.js";
import { graphSignature } from "../src/framework/construction/signature.js";
import { foldLabels } from "../src/framework/construction/fold-labels.js";
import { featureGroups, visibleGraph } from "../src/framework/construction/features.js";
import { createValidatingProbe } from "../src/framework/geometry/probe.js";
import { probeSubPartPose } from "../src/framework/pose-probe-core.js";

const box = k => k.box({size:[20,20,5]});
const drill = (k,body) => body.cut(k.cylinder({d:4,h:10})).label("Bore");
function build(k) {
  const block = k.feature("Blank", () => k.feature("Nested", () => box(k)));
  return k.feature({name:"Opening",description:"A through hole."}, () => drill(k,block));
}

test("features retain backend identity, trace, callback count and preview targeting", async () => {
  const k = await bootManifoldKernel();
  let calls = 0;
  const solid = box(k);
  expect(k.feature("Blank", () => { calls++; return solid; })).toBe(solid);
  expect(calls).toBe(1);
  expect(() => k.feature(" ",()=>solid)).toThrow(/name/);
  expect(() => k.feature("Bad",()=>null)).toThrow(/Bad/);
  expect(() => k.feature("Bad",()=>{ throw Error("failed"); })).toThrow(/Bad.*failed/);
  const { graph,solid:part } = recordConstruction(k,build);
  const plain = recordConstruction(k,k=>drill(k,box(k)));
  expect(part.volume()).toBe(plain.solid.volume());
  expect(graph.nodes).toEqual(plain.graph.nodes);
  expect(graph.features.map(f=>f.nodeIds)).toEqual([[1],[2,3,4]]);
  expect(graphSignature(graph)).not.toBe(graphSignature(plain.graph));
  const {preview} = recordConstruction(k,build,{}, {},{id:4,signature:graphSignature(graph)});
  expect(preview.positions.length).toBeGreaterThan(0);
  const folded = foldLabels(graph);
  const {groups,owners} = featureGroups(graph,folded);
  const view = open => visibleGraph(folded,groups,owners,new Set(open));
  expect(view([]).nodes.map(n=>n.id)).toEqual([-1,-2,0]);
  expect(view([-2]).byId.get(3).inputs[0].id).toBe(-1);
  expect(view([-1,-2]).nodes.map(n=>n.id)).toEqual([1,2,3,0]);
  expect(view([]).byId.get(0).inputs[0].id).toBe(-2);
});

test("shared intermediates force expansion, unused groups disappear, labels respect boundaries", async () => {
  const k = await bootManifoldKernel();
  const {graph} = recordConstruction(k,k=>{
    k.feature("Unused",()=>box(k));
    let shared;
    const block=k.feature("Shared",()=>{ shared=box(k);return shared.clone().at([25,0,0]); });
    return k.union([block.label("Copy"),shared]);
  });
  const folded = foldLabels(graph);
  expect(folded.nodes.some(n=>n.op==="label")).toBe(true);
  expect(graph.features).toHaveLength(1);
  const {groups,owners} = featureGroups(graph,folded);
  expect(groups.get(-1).note).toMatch(/intermediate/);
  expect(visibleGraph(folded,groups,owners,new Set()).byId.has(1)).toBe(false);
  expect(groups.get(-1).open).toBe(true);
});

test("validation and pose probes traverse callbacks transparently", () => {
  const probe = createValidatingProbe();
  build(probe.kernel);
  expect(probe.issues).toEqual([]);
  expect(probe.used.has("cut")).toBe(true);
  expect(probe.passedFunction()).toBe(false);
  const pose = build => probeSubPartPose({build},{view:"base",p:{},d:{}},{scope:"build"});
  expect(pose(build)).toEqual(pose(k=>drill(k,box(k))));
});
