import { expect, test } from "vitest";
import { foldLabels } from "../src/framework/construction/fold-labels.js";
import { featureGroups } from "../src/framework/construction/features.js";
import { referenceIndex, referenceable } from "../src/framework/construction/references.js";

function housing({ shift = 0, copy = false, replace = false, width = 20, source } = {}) {
  const box = (id, label) => ({id:id+shift, label, op:"box", parameterKeys:["width"], inputs:[], args:[width]});
  const graph = {
    nodes: [box(1,"Outer"), box(2,"Inner"),
      {id:3+shift, op:replace ? "shell" : "cut", args:[], label:"Hollow",
        inputs:[{id:1+shift,role:"body"},{id:2+shift,role:"tool"}]},
      ...(copy ? [box(4,"Inner")] : [])],
    features: [{ id:1, name:"Housing", description:"Open top", output:3+shift,
      nodeIds:(copy ? [2,3,4] : [2,3]).map(id => id+shift) }],
  };
  const folded = foldLabels(graph);
  const {groups} = featureGroups(graph, folded);
  const index = referenceIndex(graph, folded, groups, { part:"base", source, parameters:()=>({width}) });
  return { ...index, card: id => index.reference(groups.get(id) ?? folded.cards.get(id), "") };
}

test("an operation reference includes its authored inputs even behind a feature boundary", () => {
  const before = housing();
  const cut = before.card(3);
  expect(cut.details).toContain("tool: Inner (box)");
  expect(cut.feature).toBe("Housing");
  expect(before.card(-1).details).toContain("Result: Hollow (cut)");
  expect(housing({shift:4, width:30}).resolve(cut)).toBe(7);
  expect(housing({replace:true}).resolve(cut)).toBeNull();
  expect(before.resolve({...cut,part:"lid"})).toBeNull();
});

test("never guess among repeated operations after a structural edit", () => {
  const repeated = housing({copy:true});
  expect(repeated.resolve(repeated.card(2))).toBe(2);
  expect(repeated.resolve(housing().card(2))).toBeNull();
  expect(housing().resolve(repeated.card(2))).toBeNull();
  expect(referenceable({id:0,op:"output"})).toBe(false);
  expect(referenceable({id:1,op:"reference"})).toBe(false);
  expect(referenceable({id:-3,pattern:{}})).toBe(false);
});

test("source mapping follows a helper module and rejects a replacement call", () => {
  const part = 'import { make } from "./body.js"; export default {parts:{base:{build:make}}};';
  function helper(size) {
    const sourceFiles = {entrypoint:"main.js",files:{"main.js":part,
      "body.js":`export function make(k){ return k.box({size:[${size},20,20]}); }`}};
    const graph = {nodes:[{id:1,op:"box",inputs:[],args:[]}]};
    return referenceIndex(graph, foldLabels(graph), new Map(), {part:"base",source:part,sourceFiles,parameters:()=>({})});
  }
  const ref = helper(20).reference({id:1,op:"box",args:[]}, "Box");
  expect(ref.site?.file).toBe("body.js");
  expect(helper(25).resolve(ref)).toBeNull();
});
