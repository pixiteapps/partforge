import { beforeAll, expect, test } from "vitest";
import { bootManifoldKernel, bootOcctKernel } from "../src/testing.js";
import { circularPattern, linearPattern, placementPattern } from "partforge/geometry";
import { recordConstruction } from "../src/framework/construction/record.js";
import { graphSignature, previewBuffers } from "../src/framework/construction/signature.js";
import { foldLabels } from "../src/framework/construction/fold-labels.js";
import { foldPatterns } from "../src/framework/construction/patterns.js";
import { featureGroups, visibleGraph, navigationMap } from "../src/framework/construction/features.js";
import { sourceIndex, displayLinks } from "../src/framework/construction/source-map.js";
import { patternRows } from "../src/framework/construction/pattern-drawing.js";
import { probeSubPartPose } from "../src/framework/pose-probe-core.js";

let k;
beforeAll(async () => { k = await bootManifoldKernel(); });
const seed = k => k.box({min:[-2,-1,3],max:[2,1,7]});
const centers = solids => solids.map(s=>s.boundingBox().center.map(v=>+v.toFixed(5)));
const fold = (graph, open) => foldPatterns(graph,foldLabels(graph),open);
function build(k,p) {
  const blank = k.feature("Blank",()=>k.cylinder({d:40,h:8}));
  return k.feature("Bores",()=>{
    const tool = k.cylinder({d:p.d,h:10}).at([0,0,-1]);
    const copies = circularPattern(tool,4,{radius:p.pitch/2,startAngle:225,rotateCopies:false});
    return blank.cutAll([...copies]).label("Through holes");
  });
}
const p = {pitch:24,d:3};

test("radius form uses a local anchor, center, axis and angle/count",()=>{
  const s = seed(k);
  expect(centers(circularPattern(s,2,{center:[2,3,1],radius:7,angle:180,startAngle:90,rotateCopies:false})))
    .toEqual([[2,10,6],[-5,3,6]]);
  expect(centers(circularPattern(s,2,{radius:7,axis:[1,0,0],angle:180,rotateCopies:false})))
    .toEqual([[0,7,5],[0,0,12]]);
  expect(centers(placementPattern(s,[[5,4,0],[0,0,3],[-1,2,-1]]))).toEqual([[5,4,5],[0,0,8],[-1,2,4]]);
  expect(circularPattern(s,0)).toEqual([]);
  expect(linearPattern(s,0,[1,0,0])).toEqual([]);
  expect(placementPattern(s,[])).toEqual([]);
  expect(centers(circularPattern(s,1))).toEqual([[0,0,5]]);
  for (const opts of [{radius:-1},{radius:1,axis:[0,0,0]},{radius:1,startAngle:NaN},{startAngle:90}])
    expect(()=>circularPattern(s,2,opts)).toThrow(/circularPattern/);
  expect(()=>placementPattern(s,[[1,Infinity,0]])).toThrow(/placementPattern/);
});

test.each([["Manifold",bootManifoldKernel],["OCCT",bootOcctKernel]])("%s patterns preserve geometry, trace, controls and preview buffers",async (_,boot)=>{
  const kernel = await boot();
  try {
    const {graph,solid}=recordConstruction(kernel,build,p);
    expect(solid.volume()).toBeCloseTo(build(kernel,p).volume(),5);
    expect(solid.toMesh().positions).toEqual(build(kernel,p).toMesh().positions);
    const [pattern]=graph.patterns;
    expect(pattern.feature).toBe(2);
    expect(pattern.instances).toHaveLength(4);
    expect(pattern.offsets[0][0]).toBeCloseTo(-12/Math.SQRT2);
    const compact=fold(graph);
    expect(compact.nodes.map(n=>n.op)).toEqual(["cylinder","cylinder","at","circularPattern","cutAll"]);
    expect(compact.nodes.at(-1)).toMatchObject({label:"Through holes",inputs:[{role:"body"},{role:"tool",count:4,id:pattern.id}]});
    expect(compact.nodes[3].parameterKeys).toEqual(expect.arrayContaining(["d","pitch"]));
    const {groups,owners}=featureGroups(graph,compact);
    const focused=visibleGraph(compact,groups,owners,new Set([-2]),-2);
    expect(focused.nodes.map(n=>n.op)).toEqual(["reference","cylinder","at","circularPattern","cutAll","output"]);
    expect(focused.nodes[0].origin).toBe(-1);
    const preview=id=>recordConstruction(kernel,build,p,{},{id,signature:graphSignature(graph)}).preview;
    const multi=preview(pattern.id);
    expect(multi.instances).toHaveLength(4);
    expect(previewBuffers(multi)).toHaveLength(previewBuffers(multi.instances[0]).length);
    expect(multi.instances.map(i=>i.translation)).toEqual(pattern.offsets);
    const expanded=fold(graph,new Set([pattern.id]));
    expect(expanded.cards.get(pattern.instances[2]).copy).toBe(3);
    expect(preview(pattern.instances[2]).positions[0]).toBeGreaterThan(0);
    expect(graph.nodes.some(n=>n.copy || n.pattern)).toBe(false);
  } finally {kernel.cleanup?.();}
});

test("orbit previews retain each rotation and link repeated helpers to their own call sites",()=>{
  const build=k=>{
    const seed=k.cylinder({d:1,h:4}).at([0,12,0]);
    const a=circularPattern(seed,3);
    const b=circularPattern(seed,3,{angle:180,rotateCopies:false});
    return k.union([...a,...b]);
  };
  const {graph}=recordConstruction(k,build);
  const a=graph.patterns[0];
  expect(a.pitchRadius).toBe(12);
  expect(a.orbitStart).toBe(90);
  const {preview}=recordConstruction(k,build,{},{},{id:a.id,signature:graphSignature(graph)});
  expect(preview.instances).toHaveLength(3);
  expect(previewBuffers(preview)).toHaveLength(previewBuffers(preview.instances[0]).length*3);
  const src=`export default {parts:{body:{build:k=>{
    const seed=k.cylinder({d:1,h:4}).at([0,12,0]);
    const a=circularPattern(seed,3);
    const b=circularPattern(seed,3,{angle:180,rotateCopies:false});
    return k.union([...a,...b]);
  }}}}`;
  const compact=fold(graph);
  const links=displayLinks(sourceIndex(src)("body"),compact.nodes,compact.cards);
  expect(graph.patterns.map(p=>links.get(p.id))).toEqual([src.indexOf("circularPattern"),src.lastIndexOf("circularPattern")]);
});

test("partial use, individual transforms and split use keep actual edges",()=>{
  for (const consume of [
    (k,[a,b])=>k.union([a,b]),
    (k,[a,b,c])=>k.union([a,b,c.at([0,2,0])]),
    (k,[a,b,c])=>k.union([k.union([a,b]),c]),
  ]) {
    const {graph}=recordConstruction(k,k=>consume(k,linearPattern(seed(k),3,[6,0,0])));
    expect(fold(graph).nodes).toEqual(graph.nodes);
  }
  const {graph}=recordConstruction(k,k=>k.union([...placementPattern(seed(k),[[0,5,0],[0,2,9],[0,6,14]])]));
  expect(patternRows(fold(graph).nodes[1].pattern,String)).toContainEqual(["Projection","YZ"]);
});

test("helper recording leaves pose probes unchanged and vanished operations fall back to their feature",()=>{
  const pose=build=>probeSubPartPose({build},{view:"base",p:{},d:{}},{scope:"build"});
  expect(pose(k=>k.union(linearPattern(seed(k),2,[5,0,0])))).toEqual(
    pose(k=>{const s=seed(k);return k.union([s.clone().translate([0,0,0]),s.clone().translate([5,0,0])]);}));
  const {graph}=recordConstruction(k,build,p);
  const next=recordConstruction(k,k=>k.feature("Bores",()=>seed(k))).graph;
  const state={focused:-2,selected:graph.patterns[0].id,open:new Set([-2]),instances:new Set(),expanded:new Set()};
  navigationMap(graph,next)(state);
  expect(state).toMatchObject({focused:-1,selected:-1});
  navigationMap(next,recordConstruction(k,seed).graph)(state);
  expect(state.focused).toBeUndefined();
});
