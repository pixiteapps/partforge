import { expect, test } from "vitest";
import { relatedControls } from "../src/framework/construction/parameters.js";
import { buildTree } from "../src/framework/panel/model.js";
import { desugar } from "../src/framework/panel/legacy.js";

test("only cuts include transformed tools, filtered and deduplicated in panel order", () => {
  const tree = buildTree(desugar([{controls:[
    {key:"body", type:"slider"}, {key:"height", type:"number"},
    {key:"internal", type:"number", hidden:true}, {key:"text", type:"text"},
    {key:"depth", type:"slider", when:{enabled:1}}, {key:"kind", type:"select"},
    {key:"mode", type:"radio"}, {key:"enabled", type:"checkbox"},
  ]}]));
  const byId = new Map([
    [1, { parameterKeys:["body"], inputs:[] }],
    [2, { parameterKeys:["depth","height","text","internal","kind","unknown"], inputs:[] }],
    [3, { parameterKeys:["height","mode"], inputs:[{id:2}] }],
  ]);
  const keys = (op, enabled, relevant) => relatedControls({
    op, inputs:[{role:"body", id:1},{role:"tool", id:3}], parameterKeys:["enabled","height"],
  }, byId, tree, {enabled}, relevant);
  expect(keys("cut",1)).toEqual(["height","depth","kind","mode","enabled"]);
  expect(keys("cutAll",0,new Set(["depth","mode","enabled"]))).toEqual(["mode","enabled"]);
  expect(keys("union",1)).toEqual(["height","enabled"]);
});
