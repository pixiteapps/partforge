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
