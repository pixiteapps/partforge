// @vitest-environment happy-dom
import { expect, test, vi } from "vitest";
import { foldLabels, savedName, namingTarget } from "../src/framework/construction/fold-labels.js";
import { createDiagram } from "../src/framework/construction/diagram.js";
import { graphSignature } from "../src/framework/construction/signature.js";
import { displayLinks, sourceIndex, sourceLinks } from "../src/framework/construction/source-map.js";
import { sourceView } from "../src/framework/construction/source-view.js";

const node = (id, op, ids = [], args = []) => ({
  id, op, args, inputs: ids.map((input, i) => ({ id: input, role: i ? "tool" : "body" })),
});
const label = (id, from, name) => node(id, "label", [from], [name]);
const graph = { output: 6, nodes: [
  node(1, "box"), node(2, "cylinder"), label(3, 2, "Drill"),
  node(4, "cutAll", [1,3], [["#3"]]), label(5, 4, "Base"), label(6, 5, "Drilled base"),
] };

test("folds label chains, reconnects tools and output without changing the trace", () => {
  const snapshot = structuredClone(graph);
  const { nodes, output, cards } = foldLabels(graph);
  expect(nodes.map(n => n.id)).toEqual([1,2,4]);
  expect(output).toBe(4);
  expect(cards.get(6)).toBe(cards.get(4));
  expect(cards.get(4).inputs[1]).toEqual({id:2, role:"tool"});
  expect(cards.get(4).label).toBe("Drilled base");
  expect(cards.get(4).foldedLabels.map(n => n.id)).toEqual([5,6]);
  expect(graph).toEqual(snapshot);
});

test("shared and invalid labels keep their separate branches", () => {
  const nodes = [node(1,"box"), label(2,1,"A"), label(3,1,"B"),
    node(4,"union",[1,2,3]), label(5,4," "), label(6,5,123)];
  expect(foldLabels({nodes,output:6}).nodes).toEqual(nodes);
});

test("manual edits on old label keys survive folding, authored names suppress AI names", () => {
  const { cards } = foldLabels(graph);
  const base = cards.get(4);
  const saved = new Map([[4, { name:"AI" }]]);
  const lookup = n => saved.get(n.id);
  expect(savedName(base,lookup)).toBeUndefined();
  saved.set(6,{name:"My name",manual:true});
  expect(savedName(base,lookup)).toBe("My name");
  expect(namingTarget(base,lookup).id).toBe(6);
  saved.set(4,{name:"Override",manual:true});
  expect(savedName(base,lookup)).toBe("Override");
});

test("selecting a labelled operation links both call sites to the same card", () => {
  const pre = document.createElement("pre");
  const source = 'export default {parts:{base:{build:k=>k.box().label("Block")}}}';
  const navigate = vi.fn();
  const update = sourceView(pre,source,navigate);
  const nodes = [node(1,"box"),label(2,1,"Block")];
  const {cards} = foldLabels({nodes,output:2});
  update("base",nodes,1,cards);
  const links = [...pre.querySelectorAll(".source-link.source-current")];
  expect(links.map(el => el.textContent)).toEqual(["box","label"]);
  for (const el of links) el.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true}));
  expect(navigate.mock.calls).toEqual([[1],[1]]);
});

test("folded selections and pins use original preview IDs and signatures on redraw", () => {
  const panel = document.createElement("section");
  panel.innerHTML = '<span class="count"></span><button class="zoom-selection"></button><nav class="crumbs"></nav><div class="diagram"><svg></svg></div><aside></aside>';
  const proto = Object.getPrototypeOf(document.createElementNS("http://www.w3.org/2000/svg","text"));
  const original = proto.getComputedTextLength;
  proto.getComputedTextLength = () => 50;
  const select = vi.fn();
  const diagram = createDiagram(panel,select,{
    keys: () => [], units: { get: () => "mm", onChange: () => () => {} },
  });
  try {
    diagram.draw(graph);
    expect(panel.querySelector(".count").textContent).toBe("3 operations");
    expect(panel.querySelector(".count").title).toBe("6 recorded operations");
    expect(panel.querySelectorAll(".node")).toHaveLength(4);
    diagram.reveal(6);
    expect(select).toHaveBeenLastCalledWith(expect.objectContaining({id:4,op:"cutAll"}),graphSignature(graph));
    expect(panel.querySelector("aside").textContent).toContain("Drilled base");
    expect(panel.querySelector("aside").textContent).toContain("Label #5");
    diagram.togglePin();
    diagram.reveal(3);
    const changed = structuredClone(graph);
    changed.nodes[1].args = [{d:8,h:10}];
    diagram.draw(changed);
    expect(select).toHaveBeenLastCalledWith(expect.objectContaining({id:4}),graphSignature(changed));
    expect(diagram.selection().selected).toBe(2);
    expect(panel.querySelector(".pinned .name").textContent).toBe("Drilled base");
    expect(panel.querySelector(".pinned .args").textContent).toBe("Batch cut · 1 tool");
  } finally {
    diagram.dispose();
    proto.getComputedTextLength = original;
  }
});

test("a literal chained label disambiguates similar cutters only for Code view", () => {
  const source = `export default {parts:{base:{build:(k,p)=>{
    const part = k.box().cutAll(tools).label("Encoder");
    if (p.other) return part.cutAll(other);
    return part.cutAll(usb).label("USB-C");
  }}}}`;
  const nodes = [node(1,"box"), node(2,"cutAll",[1]), label(3,2,"Encoder"),
    node(4,"cutAll",[3]), label(5,4,"USB-C")];
  const calls = sourceIndex(source)("base");
  const { cards } = foldLabels({ nodes, output:5 });
  expect(sourceLinks(calls,nodes).has(4)).toBe(false);
  const links = displayLinks(calls,nodes,cards);
  expect(links.get(4)).toBe(source.indexOf("cutAll(usb)"));
  expect(links.get(5)).toBe(source.indexOf('label("USB-C")'));
});

test("groups expand in place, keep pinned children, and follow Code links on redraw", () => {
  const panel = document.createElement("section");
  panel.innerHTML = '<span class="count"></span><button class="zoom-selection"></button><nav class="crumbs"></nav><div class="diagram"><svg></svg></div><aside></aside>';
  const proto = Object.getPrototypeOf(document.createElementNS("http://www.w3.org/2000/svg","text"));
  const original = proto.getComputedTextLength;
  proto.getComputedTextLength = () => 50;
  const select = vi.fn();
  const diagram = createDiagram(panel,select,{
    keys: () => [], units: { get: () => "mm", onChange: () => () => {} },
  });
  const grouped = { ...graph, features:[
    { id:1, name:"Plate", nodeIds:[1], output:1 },
    { id:2, name:"Hole", description:"Locates a screw", nodeIds:[2,3,4,5,6], output:6 },
  ]};
  const cards = () => panel.querySelectorAll("g.node");
  try {
    diagram.draw(grouped);
    expect(cards()).toHaveLength(3);
    diagram.reveal(-2);
    expect(panel.querySelector("aside").textContent).toContain("Locates a screw");
    expect(select.mock.lastCall[0].previewId).toBe(6);
    const pre = document.createElement("pre");
    const code = [
      'export default {parts:{base:{build:k=>{',
      'const body=k.feature("Plate",()=>k.box());',
      '// 2. Hole',
      'return k.feature({name:"Hole"},()=>',
      'body.cutAll([k.cylinder().label("Drill")]).label("Base").label("Drilled base"));',
      '}}}}',
    ].join("\n");
    const state = diagram.selection();
    sourceView(pre,code,diagram.reveal)("base",state.nodes,state.selected,state.cards,state.groups);
    expect(pre.querySelectorAll(".feature-current")).toHaveLength(3);
    const cylinder = [...pre.querySelectorAll(".source-link")].find(el=>el.textContent==="cylinder");
    cylinder.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true}));
    expect(diagram.selection().selected).toBe(2);
    expect(panel.querySelectorAll(".feature-frame")).toHaveLength(1);
    diagram.togglePin();
    const update = structuredClone(grouped);
    update.nodes[1].args = [{d:7,h:8}];
    diagram.draw(update);
    expect(panel.querySelectorAll(".feature-frame")).toHaveLength(1);
    panel.querySelector(".feature-actions button").click();
    expect(cards()).toHaveLength(3);
    expect(panel.querySelector(".feature.pinned .name").textContent).toBe("Hole");
    expect(select.mock.lastCall[0].id).toBe(2);
    diagram.togglePin();
    expect(select.mock.lastCall[0].id).toBe(-2);
  } finally {
    diagram.dispose();
    proto.getComputedTextLength = original;
  }
});

test("the automatic neighborhood limit applies inside focus and drops when its feature disappears", () => {
  const panel = document.createElement("section");
  panel.innerHTML = '<span class="count"></span><button class="zoom-selection"></button><nav class="crumbs"></nav><div class="diagram"><svg></svg></div><aside></aside>';
  const proto = Object.getPrototypeOf(document.createElementNS("http://www.w3.org/2000/svg","text"));
  const original = proto.getComputedTextLength;
  proto.getComputedTextLength = () => 50;
  const diagram = createDiagram(panel,vi.fn(),{
    design:"Plate", keys: () => [], units: { get: () => "mm", onChange: () => () => {} },
  });
  const nodes=[node(1,"box")];
  for (let id=2;id<=151;id++) nodes.push(node(id,"translate",[id-1],[[1,0,0]]));
  const blank={id:1,name:"Blank",nodeIds:[1],output:1};
  try {
    diagram.draw({nodes,output:151,features:[blank,
      {id:2,name:"Long run",nodeIds:nodes.slice(1).map(n=>n.id),output:151}]});
    expect(panel.querySelectorAll(".node")).toHaveLength(3);
    diagram.reveal(-2);
    diagram.shortcut({key:"f"});
    expect(panel.querySelector(".count").textContent).toContain("neighborhood");
    expect(panel.querySelectorAll(".node").length).toBeLessThan(32);
    diagram.reveal(58);
    expect(panel.querySelector(".crumbs").textContent).toContain("Translate");
    diagram.draw({nodes:[nodes[0]],output:1,features:[blank]});
    expect(panel.querySelector(".crumbs").hidden).toBe(true);
    expect(diagram.back()).toBe(false);
  } finally {
    diagram.dispose();
    proto.getComputedTextLength = original;
  }
});
