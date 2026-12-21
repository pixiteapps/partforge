// @vitest-environment happy-dom
import { expect, test } from "vitest";
import { sourceView } from "../src/framework/construction/source-view.js";
import { highlightSource } from "../src/framework/construction/highlight.js";

test("highlighting preserves source offsets and treats embedded HTML as text", () => {
  const pre = document.createElement("pre");
  const source = '// <img src=x> 🐋\r\n\tconst part = { label: "<b>\\n</b>", r: 1.25 };\n'
    + '/* comment */ build (`r=${part.r}`, /ab+c/i);\n';
  highlightSource(pre, source);
  expect(pre.textContent).toBe(source);
  expect(pre.querySelector("img,b")).toBeNull();
  expect(pre.querySelectorAll(".js-comment")).toHaveLength(2);
  expect(pre.querySelector(".js-keyword").textContent).toBe("const");
  expect(pre.querySelector(".js-property").textContent).toBe("label");
  expect(pre.querySelector(".js-literal").textContent).toBe("1.25");
  expect(pre.querySelector(".js-call").textContent).toBe("build");
  expect([...pre.querySelectorAll(".js-string")].map(el => el.textContent)).toContain("/ab+c/i");
});

test("a tokenizer error leaves the original view untouched", () => {
  const pre = document.createElement("pre");
  const source = 'const text = "unfinished';
  pre.textContent = source;
  expect(() => highlightSource(pre, source)).toThrow();
  expect(pre.textContent).toBe(source);
  expect(pre.childElementCount).toBe(0);
});

test("a guarded slot links the full path to the profile and leaves the extrusion selectable", () => {
  const source = `import { pathProfile } from "partforge/geometry";
export default {parts:{cover:{build:(k,p,d)=>{
  return k.feature("Slots", () => {
    const r = d.slotR, a = d.slotEnd;
    const profile = a <= 0 ? null : pathProfile([-a, -r])
      .lineTo([a, -r]).arcTo([a, r], [a + r, 0])
      .lineTo([-a, r]).arcTo([-a, -r], [-a - r, 0]).close();
    return profile ? k.extrude({profile, h:p.thickness + 2}) : k.cylinder({r,h:4});
  });
}}}};`;
  const pre = document.createElement("pre");
  const visited = [];
  const update = sourceView(pre,source,id => visited.push(id));
  const nodes = [
    {id:19,op:"profile",inputs:[]},
    {id:20,op:"extrude",inputs:[{id:19,role:"profile"}]},
  ];
  update("cover",nodes,19);
  expect(pre.textContent).toBe(source);
  const active = () => [...pre.querySelectorAll(".source-link.source-current")].map(el => el.textContent);
  expect(active()).toEqual(["pathProfile","lineTo","arcTo","lineTo","arcTo","close"]);
  expect(pre.querySelectorAll(".source-line.source-current")).toHaveLength(3);
  for (const token of pre.querySelectorAll(".source-link"))
    token.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true}));
  expect(visited).toEqual([19,19,19,19,19,19,20]);
  update("cover",nodes,20);
  expect(active()).toEqual(["extrude"]);
  expect(pre.querySelectorAll(".source-line.source-current")).toHaveLength(1);
});

test("scoped profile names and inline loft sections lead to their own outlines", () => {
  const source = `export default {parts:{cover:{build:k=>{
    const profile = circleProfile(6);
    const base = k.extrude({profile,h:1});
    return k.feature("Cap",()=>{
      const profile = roundedProfile(5);
      return k.loft({rings:[
        {polygon:profile,z:1},
        {polygon:[[0,0],[1,0],[0,1]],z:2}
      ]});
    });
  }}}};`;
  const pre = document.createElement("pre");
  const update = sourceView(pre,source,()=>{});
  const nodes = [
    {id:1,op:"profile",inputs:[]},
    {id:2,op:"extrude",inputs:[{id:1,role:"profile"}]},
    {id:3,op:"profile",inputs:[]},
    {id:4,op:"profile",inputs:[]},
    {id:5,op:"loft",inputs:[{id:3,role:"section 1"},{id:4,role:"section 2"}]},
  ];
  for (const [id,snippet] of [[1,"circleProfile"],[3,"roundedProfile"],[4,"[[0,0]"]]) {
    update("cover",nodes,id);
    expect(pre.querySelector(".source-line.source-current")?.textContent).toContain(snippet);
  }
});

test("switching tabs follows imported builds in both directions without mixing module scopes", () => {
  const entry = `import { make as shell } from "./lib/body.js";
const blank = k => k.box(1);
export default {parts:{body:{build:k=>shell(k)},lid:{build:k=>blank(k)}}};`;
  const files = {
    "part.js": entry,
    "lib/body.js": `import blank from "../shape.js";
export function make(k) {
  return k.feature("Housing", () => blank(k).translate([1,0,0]));
}`,
    "shape.js": "export default function blank(k) { return k.box(2); }",
    "unused.js": "throw new Error('unrelated');",
  };
  const pre = document.createElement("pre");
  const visited = [];
  const update = sourceView(pre, entry, id => visited.push(id), {entrypoint:"part.js",files});
  const nodes = [{id:1,op:"box",inputs:[]},{id:2,op:"translate",inputs:[{id:1,role:"body"}]}];
  const groups = new Map([[-1,{id:-1,label:"Housing",members:nodes}]]);
  const current = () => pre.querySelector(".source-line.source-current")?.textContent;
  update("body",nodes,1,undefined,groups);
  expect(current()).toContain("k.box(2)");
  expect(pre.textContent).toContain("// lib/body.js");
  expect(pre.textContent).not.toContain("unrelated");
  pre.querySelector(".source-link.source-current").dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true}));
  expect(visited).toEqual([1]);
  update("body",nodes,-1,undefined,groups);
  expect(pre.querySelector(".source-link.source-current").textContent).toBe("feature");
  update("body",nodes,2,undefined,groups);
  expect(pre.querySelector(".source-link.source-current").textContent).toBe("translate");
  update("lid",nodes.slice(0,1),1);
  expect(current()).toContain("k.box(1)");
});

test("repeated features and individual pattern copies navigate to their own source", () => {
  const entry = `export default {parts:{body:{build:k=>{
    const a = k.feature("Posts", () => k.cylinder(1));
    return k.feature("Holes", () => drills.map(d => circularPattern(k.cylinder(d), 4)));
  }}}};`;
  const nodes = ["cylinder","cylinder","translate","cylinder","translate"].map((op,i)=>({id:i+1,op,inputs:[]}));
  const groups = new Map([
    [-1,{id:-1,label:"Posts",members:nodes.slice(0,1)}],
    [-2,{id:-2,label:"Holes",members:nodes.slice(1)}],
  ]);
  const patterns = [3,5].map(id=>({id:id+.5,kind:"circular",nodeIds:[id]}));
  const pre = document.createElement("pre");
  const update = sourceView(pre,entry,()=>{});
  for (const [id, token] of [[1,"cylinder"],[2,"cylinder"],[3,"circularPattern"],[4,"cylinder"],[5,"circularPattern"]]) {
    update("body",nodes,id,undefined,groups,patterns);
    expect(pre.querySelector(".source-line.source-current").textContent).toContain(id===1?"Posts":"Holes");
    expect(pre.querySelector(".source-link.source-current").textContent).toBe(token);
  }
});

test("chained operations distinguish repeated calls from an unused branch", () => {
  const source = `export default {parts:{body:{build:(k,p)=> k.feature("Slots", () =>
    p.long ? k.union([
      k.cylinder(1).at([-1,0,0]),
      k.cylinder(1).at([1,0,0])
    ]) : k.cylinder(2)
  )}}}`;
  const nodes = [
    {id:1,op:"cylinder",inputs:[]}, {id:2,op:"at",inputs:[{id:1,role:"body"}]},
    {id:3,op:"cylinder",inputs:[]}, {id:4,op:"at",inputs:[{id:3,role:"body"}]},
  ];
  const pre = document.createElement("pre");
  const update = sourceView(pre,source,()=>{});
  const groups = new Map([[-1,{id:-1,label:"Slots",members:nodes}]]);
  for (const id of [1,2,3,4]) {
    update("body",nodes,id,undefined,groups);
    expect(pre.querySelector(".source-line.source-current").textContent).toContain(id<3?"[-1":"[1");
    expect(pre.querySelector(".source-link.source-current").textContent).toBe(nodes[id-1].op);
  }
});
