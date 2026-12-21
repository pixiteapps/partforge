import { test, expect, beforeAll } from "vitest";
import { bootManifoldKernel } from "../src/testing.js";
import { screwHoleDimensions as dimensions, screwHoleParameters, linearPattern, circularPattern } from "partforge/geometry";
import { recordConstruction } from "../src/framework/construction/record.js";
import { graphSignature, previewBuffers } from "../src/framework/construction/signature.js";
import { foldLabels } from "../src/framework/construction/fold-labels.js";
import { foldPatterns } from "../src/framework/construction/patterns.js";
import { displayLinks, sourceIndex } from "../src/framework/construction/source-map.js";
import { readFileSync } from "node:fs";
import part from "../src/parts/screw-hole.js";

let k;
beforeAll(async () => { k = await bootManifoldKernel(); });

const sizes = [
  ["M2",2.2,2.4,2.6], ["M2.5",2.7,2.9,3.1], ["M3",3.2,3.4,3.6],
  ["M4",4.3,4.5,4.8], ["M5",5.3,5.5,5.8], ["M6",6.4,6.6,7],
];
test.each(sizes)("%s clearance and seat profiles", (size,...bores) => {
  for (const [i,fit] of ["close","normal","loose"].entries()) {
    for (const seat of ["none","countersink","counterbore"]) {
      const options = { size, fit, seat, depth:10 };
      const d = dimensions(options);
      expect(d.bore).toBe(bores[i]);
      if (seat !== "none") expect(d.headTop).toBe(0);
      const stock = k.cylinder({d:20,h:10});
      const cut = stock.cut(k.screwHole(options).at([0,0,10]));
      const r = d.bore/2, R = d.seatDiameter/2, h = d.recessDepth;
      const expected = Math.PI*(r*r*(10-h) + h*(seat==="counterbore"?R*R:(R*R+r*R+r*r)/3));
      expect(Math.abs((stock.volume()-cut.volume())/expected - 1)).toBeLessThan(.025);
    }
  }
});

test("blind pilots, custom dimensions, offsets and angles", () => {
  const options = {type:"pilot",boreDiameter:2.4,depth:5,through:false,clearance:.1};
  expect(dimensions(options)).toMatchObject({bore:2.5,seat:"none",title:"M3 Pilot Hole"});
  const hole = k.screwHole(options);
  expect(hole.boundingBox().min[2]).toBeCloseTo(-5);
  expect(hole.rotateY(90).boundingBox().min[0]).toBeCloseTo(-5);
  const custom = {size:"custom",diameter:3.5,boreDiameter:4,angle:82,headDiameter:8,depth:10};
  const flush = dimensions(custom);
  expect(flush.recessDepth).toBeCloseTo(2/Math.tan(41*Math.PI/180));
  expect(dimensions({...custom,offset:.2}).headTop).toBeCloseTo(-.2);
  expect(dimensions({...custom,offset:-.2}).headTop).toBeCloseTo(.2);
  expect(dimensions({...custom,seat:"counterbore",headHeight:4,recessDepth:5}).headTop).toBe(-1);
});

test("invalid tools fail before the cut", () => {
  for (const options of [{size:"M7"},{size:"custom"},{angle:180},{fit:"tight"},{type:"pilot"},
    {type:"pilot",boreDiameter:3},{offset:-5},{seat:"counterbore",recessDepth:3},
    {depth:0},{depth:NaN},{boreDiameter:2},{offset:.3,recessDepth:1},{typo:2}]) {
    expect(()=>k.screwHole({depth:3,...options})).toThrow(/screwHole/);
  }
  const h = screwHoleParameters("mount");
  expect(()=>h.options({...h.defaults,mountThrough:0},4)).toThrow(/blind depth/);
});

test("lid uses one traced tool, an editable pattern and a preview-only screw", () => {
  const build = part.parts.lid.build;
  const {graph,solid} = recordConstruction(k,build,part.defaults);
  const holes = graph.nodes.filter(n=>n.hole);
  expect(holes).toHaveLength(1);
  const tool = holes[0];
  expect(tool.parameterKeys).toEqual(expect.arrayContaining(["holeSize","holeFit","holeSeat","lid"]));
  expect(tool.hole.title).toBe("M3 Countersunk Hole");
  const folded = foldPatterns(graph,foldLabels(graph));
  expect(folded.patterns.size).toBe(1);
  const source = readFileSync(new URL("../src/parts/screw-hole.js",import.meta.url),"utf8");
  const links = displayLinks(sourceIndex(source)("lid"),folded.nodes,folded.cards);
  expect(links.get(tool.id)).toBe(source.indexOf("screwHole("));
  const signature = graphSignature(graph);
  const {preview,solid:again} = recordConstruction(k,build,part.defaults,{}, {id:tool.id,signature});
  expect(preview.screw).toBe(true);
  expect(previewBuffers(preview)).toContain(preview.ghosts[0].positions.buffer);
  expect(again.volume()).toBeCloseTo(solid.volume());
  const updated = recordConstruction(k,build,{...part.defaults,holeSize:"M4"});
  expect(graphSignature(updated.graph)).toBe(signature);
  expect(updated.solid.volume()).toBeLessThan(solid.volume());
  const pilot = recordConstruction(k,part.parts.base.build,{...part.defaults,holeSize:"M4"}).graph;
  expect(pilot.nodes.find(n=>n.hole).hole.bore).toBe(3.5);
});

test("linear and circular patterns remove the expected multiple of one hole", () => {
  const stock = k.cylinder({d:60,h:5});
  const tool = k.screwHole({depth:5}).at([0,0,5]);
  const removed = stock.volume()-stock.cut(tool).volume();
  for (const copies of [linearPattern(tool,3,[10,0,0]),circularPattern(tool,4,{radius:15})]) {
    expect(stock.volume()-stock.cutAll(copies).volume()).toBeCloseTo(removed*copies.length,2);
  }
});
