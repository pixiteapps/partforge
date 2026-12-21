import { expect, test } from "vitest";
import { describe } from "../src/framework/construction/describe.js";
import { graphContext } from "../src/framework/construction/context.js";
import { graphSignature } from "../src/framework/construction/signature.js";

const source = `export default {parts:{base:{build(k,p){
  const body = k.box({ min:[0,0,0], max:[10,20,30] });
  return body.cut(k.cylinder({d:p.d, h:40}).translate([0,0,-2]));
}}}}`;
const body = (id) => ({ role: "body", id });
const graph = (diameter) => [
  { id: 1, op: "box", args: [{ min: [0, 0, 0], max: [10, 20, 30] }], inputs: [] },
  { id: 2, op: "cylinder", args: [{ d: diameter, h: 40 }], parameterKeys: ["d"], inputs: [] },
  { id: 3, op: "translate", args: [[0, 0, -2]], inputs: [body(2)] },
  { id: 4, op: "cut", args: ["#3"], inputs: [body(1), { id: 3, role: "tool" }] },
];
test("cut follows positioned tools without inventing intent or through holes", () => {
  const nodes = graph(25.4);
  const index = new Map(nodes.map((n) => [n.id, n]));
  expect(describe(nodes[3], index, "in")).toBe(
    "Removes material where body #1 overlaps a cylindrical tool 1 in across.",
  );
  expect(describe(nodes[0], index, "mm")).toContain("10 mm × 20 mm × 30 mm");
  expect(describe(nodes[2], index, "mm")).toContain("Z -2 mm");
  expect(describe({ ...nodes[3], op: "unknown" }, index, "mm")).toContain("#1, #3");
});
test("display names never affect preview signatures, name keys survive slider changes", () => {
  const nodes = graph(7);
  const before = graphSignature({ nodes, output: 4 });
  nodes[1].displayName = "Bore tool";
  expect(graphSignature({ nodes, output: 4 })).toBe(before);
  const first = graphContext(nodes, "base", source, { d: 7, other: 3 });
  const second = graphContext(graph(9), "base", source, { d: 9 });
  expect(first.get(2).values).toEqual({ d: 7 });
  expect(second.get(2).values).toEqual({ d: 9 });
  expect(first.get(4).key).toBe(second.get(4).key);
  expect(first.get(2).snippet).toContain("p.d");
  expect(first.get(2).usedBy).toEqual([3]);
  expect(first.get(2)).not.toHaveProperty("displayName");
});
test("unmapped repeated operations stay distinct and don't inherit another branch's name", () => {
  const a = { id: 1, op: "cylinder", args: [{ r: 5 }], inputs: [] };
  const b = { ...a, id: 2 };
  const first = graphContext([a, b], "base", "invalid source!", {});
  expect(first.get(1).key).not.toBe(first.get(2).key);
  expect(graphContext([a], "base", "invalid source!", {}).get(1).key).not.toBe(first.get(1).key);
});

test("side extrusion distinguishes the start coordinate from the direction of travel", () => {
  const node = { op: "extrude", args: [{ plane: "XZ", offset: 25.4, h: 50.8 }] };
  expect(describe(node, new Map(), "in")).toBe("Extends the XZ profile from Y = 1 in by 2 in along −Y.");
});
