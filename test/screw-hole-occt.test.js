import { test, expect } from "vitest";
import { bootOcctKernel } from "../src/testing.js";
import part from "../src/parts/screw-hole.js";

test("OCCT preserves exact seats, pilot depth and analytic STEP faces", async () => {
  const k = await bootOcctKernel();
  const stock = k.cylinder({d:20,h:8});
  for (const [options,removed] of [
    [{type:"pilot",boreDiameter:2.5,through:false,depth:5}, 1.25**2*5],
    [{seat:"counterbore",depth:8}, 1.7**2*5+2.95**2*3],
    [{seat:"countersink",depth:8}, 1.7**2*6.7+1.3*(3**2+3*1.7+1.7**2)/3],
  ]) {
    const result = stock.cut(k.screwHole(options).at([0,0,8]));
    expect(stock.volume()-result.volume()).toBeCloseTo(Math.PI*removed,3);
  }
  const lid = part.parts.lid.build(k,part.defaults);
  const step = new TextDecoder().decode(await k.toSTEP([{name:"lid",solid:lid}]));
  expect(step).toContain("CONICAL_SURFACE");
  expect(step).toContain("CYLINDRICAL_SURFACE");
},30000);
