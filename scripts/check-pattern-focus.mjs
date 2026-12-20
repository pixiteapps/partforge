// Run against npm run dev. Supply the same fixture to the main thread,
// source viewer and workers without adding another demo page.
import { chromium } from "playwright";
import assert from "node:assert/strict";

const source = `
import { circularPattern } from "/src/framework/geometry/polygon.js";
export default {
  meta:{title:"Drill plate",units:"mm"},
  parameters:[{title:"Plate",controls:[
    {type:"number",key:"pitch",label:"Pitch",min:10,max:30,step:1},
    {type:"checkbox",key:"holes",label:"Drill holes"},
  ]}],
  defaults:{pitch:20,holes:true},
  parts:{spacer:{views:["spacer"],build(k,p) {
    const base=k.feature("Plate",()=>k.cylinder({d:40,h:8}));
    if (!p.holes) return base;
    return k.feature("Drilling",()=>{
      const seed=k.cylinder({d:3,h:10}).at([0,0,-1]);
      return base.cutAll(circularPattern(seed,4,{radius:p.pitch/2,rotateCopies:false}));
    });
  }}},
  views:{spacer:{label:"Plate"}}
};`;

const browser = await chromium.launch({args:["--enable-unsafe-swiftshader"]});
try {
  const page = await browser.newPage({viewport:{width:1480,height:920}});
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on("pageerror",error=>errors.push(error.message));
  await page.route("**/src/parts/demo.js*",route => route.fulfill({
    contentType:"application/javascript",
    body:route.request().url().includes("raw") ? "export default "+JSON.stringify(source) : source,
  }));
  await page.goto((process.argv[2] ?? "http://127.0.0.1:5173")+"/demo.html");
  await page.waitForSelector("#download:enabled");
  await page.click(".pf-graph-button");
  const graph = page.locator(".pf-graph");
  const button = name => graph.getByRole("button",{name,exact:true});
  const canvas = graph.locator(".diagram svg");
  const card = name => graph.locator('.node[aria-label^="'+name+'"]');
  const transform = () => canvas.locator(":scope > g").getAttribute("transform");
  const crumbs = graph.locator(".crumbs");
  const press = async key => { await canvas.focus(); await page.keyboard.press(key); };
  const set = params => page.evaluate(p=>window.__pfRuntime.setParams(p),params);

  await button("Expand Drilling").click();
  const pattern = card("Circular pattern");
  await pattern.focus();
  await page.keyboard.press("Space");
  await page.locator('.pf-node-preview[data-state="solid"]').waitFor();
  await page.click(".node-pin");
  await canvas.hover({position:{x:10,y:15}});
  const before = await transform();
  await page.mouse.wheel(0,-150);
  await page.waitForFunction(t=>document.querySelector(".diagram svg > g").getAttribute("transform")!==t,before);
  const moved = await transform();
  await press("f");
  await crumbs.waitFor();
  await graph.locator(".reference").click();
  assert.match(await crumbs.innerText(),/Plate/);
  await button("Back").click();
  assert.equal(await page.locator(".node-pin").getAttribute("aria-pressed"),"true");
  await press("Alt+ArrowLeft");
  assert.equal(await transform(),moved);
  await page.click(".node-pin");
  await press("f");
  await button("Show instances").click();
  await card("Copy 3").click();
  assert.match(await crumbs.innerText(),/Copy 3/);
  await button("Show code").click();
  assert.equal(await graph.locator(".source-current.source-link").innerText(),"circularPattern");
  await graph.locator(".source-link").filter({hasText:/^feature$/}).first().click();
  assert.match(await crumbs.innerText(),/Plate/);
  await button("Back").click();
  await button("Circular pattern").click();
  await page.emulateMedia({reducedMotion:"reduce"});
  await press("z");
  const zoomed = await transform();
  await set({pitch:24});
  await graph.locator(".pattern .args").filter({hasText:"Ø24"}).waitFor();
  assert.equal(await transform(),zoomed);
  assert.match(await crumbs.innerText(),/Drilling/);
  await press("Shift+z");
  assert.notEqual(await transform(),zoomed);
  await page.setViewportSize({width:390,height:844});
  await graph.locator(".zoom-selection").click();
  assert.ok(await graph.evaluate(g=>g.scrollWidth<=g.clientWidth));
  await set({holes:false});
  await crumbs.waitFor({state:"hidden"});
  await card("Plate").waitFor();
  assert.deepEqual(errors,[]);
  console.log("Pattern focus passed");
} finally { await browser.close(); }
