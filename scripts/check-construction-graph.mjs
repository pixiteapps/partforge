// Run against npm run dev. Optionally pass a different Vite origin.
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { chromium } from "playwright";

const browser = await chromium.launch();
const origin = process.argv[2] ?? "http://127.0.0.1:5173";
try {
  const page = await browser.newPage({viewport:{width:1280,height:830}});
  const errors = [];
  page.on("pageerror", e => { errors.push(e); console.error(e); });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {value: {writeText: async text => { window.copied = text; }}});
    window.graphJobs = 0;
    window.nodeJobs = 0;
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (msg,...rest) {
      if (msg.type === "generate" && window.failBuild) {
        queueMicrotask(() => this.dispatchEvent(new MessageEvent("message", {
          data: { type:"error", message:"Simulated invalid dimension" },
        })));
        return;
      }
      if (msg.type === "construction-preview") {
        window.nodeJobs++;
        window.lastPreview = { id: msg.target.id, params: structuredClone(msg.params) };
      }
      if (msg.type === "construction-graph") {
        window.graphJobs++;
        if (window.holdGraph) {
          window.replyGraph = message => this.dispatchEvent(new MessageEvent("message", {
            data: { ...message, jobId: msg.jobId },
          }));
          return;
        }
      }
      return post.call(this,msg,...rest);
    };
  });
  // Observe the public host callback without changing the shipped demo.
  await page.route("**/src/app-demo.js*", async route => {
    const response = await route.fetch();
    const body = (await response.text()).replace("constructionGraph: { source }", `
      onParamsCommit(event) { (window.commits ??= []).push(event); },
      constructionGraph: { source, request: window.testGraphRequest, onAddToChat: ref => window.chatRef = ref }`);
    await route.fulfill({response, body});
  });
  for (const demo of ["demo","bracket","gearbox"]) {
    await page.goto(origin + "/" + demo + ".html");
    await page.waitForSelector("#download:enabled");
    assert.equal(await page.evaluate(()=> window.graphJobs),0);
    await page.click('button[aria-label="Construction graph"]');
    const panel = page.locator(".pf-graph");
    const nodes = panel.locator(".node");
    try { await nodes.first().waitFor({timeout:6000}); }
    catch (err) { console.error(await panel.innerText()); throw err; }
    const preview = page.locator(".pf-node-preview");
    const aside = panel.locator("aside");
    async function zoomToSelection() {
      await panel.getByRole("button", {name:"Zoom to selection", exact:true}).click();
      await page.waitForFunction(() => {
        const svg = document.querySelector(".pf-graph .diagram svg");
        const view = svg.getBoundingClientRect();
        const card = svg.querySelector('.node[aria-pressed="true"] > rect').getBoundingClientRect();
        return Math.abs(card.x + card.width/2 - view.x - view.width/2) < 1 &&
          Math.abs(card.y + card.height/2 - view.y - view.height/2) < 1;
      });
    }
    const pin = preview.getByRole("button", {name:"Pin preview", exact:true});
    const unpin = preview.getByRole("button", {name:"Unpin", exact:true});
    const field = label => aside.locator(".slider").filter({hasText:label}).locator(".num");
    async function settled() {
      await page.evaluate(() => window.__pfRuntime?.whenSettled());
      await page.locator('.pf-node-preview[data-state="solid"]:visible').waitFor();
    }
    const show = async (op, kind) => {
      await panel.locator('.node[aria-label^="'+op+'"]').first().click();
      try { await page.locator('.pf-node-preview[data-state="'+kind+'"]:visible').waitFor({timeout:8000}); }
      catch (err) { console.error(await panel.innerText()); throw err; }
    };
    if (demo === "demo") {
      assert.equal(await nodes.count(),5);
      await page.evaluate(()=> window.__pfRuntime.setParams({flange_d:16}));
      await panel.locator('.node[aria-label^="Union"]').waitFor();
      assert.equal(await nodes.count(),7);
      const camera = () => page.evaluate(()=>window.__pfRuntime.getViewerState().camera);
      const initial = await camera();
      const capture = () => page.evaluate(()=>window.__pfRuntime.captureCurrent({width:240,height:200}));
      const stl = async () => {
        const [download] = await Promise.all([page.waitForEvent("download"),page.click("#download")]);
        return readFileSync(await download.path());
      };
      const image = await capture();
      const finished = await stl();
      await show("Union","solid");
      await aside.getByRole("button", {name:"Add to chat"}).click();
      const reference = await page.evaluate(() => window.chatRef);
      assert.equal(reference.op, "union");
      assert.equal(reference.part, "spacer");
      assert.ok(reference.site);
      assert.ok(image);
      assert.equal(await capture(),image);
      assert.deepEqual(await stl(),finished);
      await show("Translate","solid");
      await show("Union","solid");
      assert.equal(await page.evaluate(()=>window.nodeJobs),2);
      await preview.locator(".node-fit").click();
      await page.evaluate(async () => { window.__pfRuntime.setParams({flange_d:18}); await window.__pfRuntime.whenSettled(); });
      await page.waitForFunction(() => window.nodeJobs === 3);
      await page.locator('.pf-node-preview[data-state="solid"]').waitFor();
      await page.evaluate(()=>window.__pfRuntime.setParams({flange_d:0}));
      await preview.waitFor({state:"hidden"});
      await page.evaluate(()=>window.__pfRuntime.setParams({flange_d:16}));
      await panel.locator('.node[aria-label^="Union"]').waitFor();
      await show("Cylinder","solid");
      await panel.locator('.node[aria-label^="Output"]').click();
      assert.ok(await preview.isHidden());
      await nodes.first().focus();
      await page.keyboard.press("Enter");
      await preview.waitFor();
      await page.keyboard.press("Escape");
      assert.ok(await preview.isHidden());
      assert.deepEqual(await camera(),initial);
      await show("Cut","solid");
      const ghost = preview.getByRole("button",{ name:"Ghost tool" });
      assert.equal(await ghost.getAttribute("aria-pressed"), "true");
      if (process.env.GRAPH_SCREENSHOTS) await page.screenshot({path:process.env.GRAPH_SCREENSHOTS+"/ghost.png"});
      await ghost.click();
      assert.equal(await ghost.getAttribute("aria-pressed"), "false");
      await ghost.click();
      assert.equal(await capture(),image);
      assert.match(await aside.innerText(), /tool/);
      assert.doesNotMatch(await aside.innerText(), /connections|zoom to selection|show code/i);
      assert.ok(await panel.locator(".lit").count());
      await zoomToSelection();
      await panel.locator(".expand").click();
      const diagram = panel.locator(".diagram svg");
      const transform = () => diagram.locator(":scope > g").getAttribute("transform");
      await panel.locator(".fit").click();
      const before = await transform();
      await diagram.hover({position:{x:8,y:8}});
      await page.mouse.wheel(0,-180);
      await page.waitForFunction(value => document.querySelector(".pf-graph .diagram svg > g").getAttribute("transform") !== value, before);
      await panel.locator(".fit").click();
      assert.equal(await transform(),before);
      await panel.locator(".expand").click();
      await show("Cut","solid");
      await pin.click();
      const beforeSelection = await page.evaluate(() => window.nodeJobs);
      await show("Cylinder","solid");
      assert.equal(await page.evaluate(() => window.nodeJobs), beforeSelection);
      assert.equal(await panel.locator(".node.pinned .name").textContent(),"Cut");
      assert.equal(await panel.locator('.node[aria-pressed=true] .name').textContent(),"Cylinder");
      assert.ok(await ghost.isVisible());
      const diameter = field("Outer diameter");
      const main = page.locator("#controls .slider").filter({hasText:"Outer diameter"}).locator(".num");
      const original = await diameter.elementHandle();
      await diameter.fill("11.50");
      await settled();
      assert.ok(await original.evaluate(el => el === document.activeElement && el.value === "11.50"));
      assert.equal(await main.inputValue(),"11.5");
      assert.equal(await page.evaluate(() => window.lastPreview.id),6);
      assert.equal(await page.evaluate(() => window.lastPreview.params.od),11.5);
      assert.ok(await unpin.isVisible());
      assert.equal(await page.locator("#controls .preset").inputValue(),"Custom");
      assert.match(await nodes.first().textContent(), /11\.5/);
      await diameter.press("Enter");
      const commits = await page.evaluate(() => window.commits);
      assert.equal(commits.length,1);
      assert.deepEqual(commits[0].changed,["od"]);
      assert.equal(commits[0].params.od,11.5);
      if (!await main.isVisible()) await page.locator("#controls .adv-toggle").first().click();
      await main.fill("12");
      await main.press("Enter");
      await settled();
      assert.equal(await diameter.inputValue(),"12");
      await page.evaluate(() => window.failBuild = true);
      await diameter.fill("13");
      await panel.getByText(/Simulated invalid dimension/).waitFor();
      assert.ok(await page.isDisabled("#download"));
      assert.match(await preview.innerText(), /Last successful preview/);
      assert.ok(await original.evaluate(el => el === document.activeElement));
      await page.evaluate(() => window.failBuild = false);
      await diameter.fill("14");
      await diameter.press("Enter");
      await settled();
      assert.ok(await page.isEnabled("#download"));
      await page.click('[data-units="in"]');
      await diameter.fill("1/2");
      await diameter.press("Enter");
      await settled();
      await page.click('[data-units="mm"]');
      assert.equal(await main.inputValue(),"12.7");
      const range = aside.locator('input[type=range]').first();
      const rect = await range.boundingBox();
      await page.mouse.move(rect.x + rect.width * .25, rect.y + rect.height / 2);
      await page.mouse.down();
      await settled();
      await page.mouse.move(rect.x + rect.width * .4, rect.y + rect.height / 2);
      await page.mouse.up();
      await settled();
      assert.ok(Number(await main.inputValue()) > 15);
      await panel.locator('.node[aria-label^="Cylinder"]').last().click();
      await settled();
      assert.match(await aside.innerText(), /1\.8 mm/);
      await field("Bore").fill("4");
      await field("Bore").press("Enter");
      await settled();
      assert.match(await aside.innerText(), /2\.1 mm/);
      assert.equal(await page.evaluate(() => window.lastPreview.id),6);
      assert.equal(await page.evaluate(() => window.lastPreview.params.bore),4);
      assert.match(await preview.innerText(),/#6 · cut/);
      await unpin.click();
      await settled();
      assert.match(await preview.innerText(),/#4 · cylinder/);
      assert.ok(await ghost.isHidden());
      assert.equal(await panel.locator(".node.pinned").count(),0);
      await show("Cut","solid");
      await pin.click();
      await ghost.click();
      await field("Bore").fill("5");
      await field("Bore").press("Enter");
      await settled();
      assert.equal(await ghost.getAttribute("aria-pressed"), "false");
      await panel.locator('.node[aria-label^="Cylinder"]').nth(1).click();
      await aside.locator('input[type=checkbox]').uncheck();
      await aside.waitFor({state:"hidden"});
      assert.equal(await panel.locator(".node.pinned").count(),0);
      assert.ok(await preview.isHidden());
      await page.evaluate(()=>window.__pfRuntime.setParams({flange_d:16}));
      await panel.locator('.node[aria-label^="Union"]').waitFor();
    }
    if (demo === "bracket") {
      await panel.locator('.node[aria-label^="Extrude"]').waitFor();
      await page.click("#theme");
      await show("Extrude","solid");
      await field("Thickness").fill("7");
      await field("Thickness").press("Enter");
      await settled();
      await panel.locator('.node[aria-label="Extrude 7 mm"]').waitFor();
      await show("Batch cut","profile");
      await show("Cut","profile");
      await preview.locator(".node-top").click();
    }
    if (demo === "gearbox") {
      await panel.locator("select").selectOption("gear2");
      await panel.locator('.node[aria-label^="Extrude"]').waitFor();
      await show("Gear outline","profile");
      assert.equal(await aside.locator("input").count(),0);
      assert.match(await aside.locator(".node-values").innerText(), /Teeth\s*30/);
      assert.doesNotMatch(await aside.innerText(), /operation arguments/i);
      assert.equal(await aside.locator("pre").count(), 0);
      await preview.locator(".node-top").click();
      if (process.env.GRAPH_SCREENSHOTS) await page.screenshot({path:process.env.GRAPH_SCREENSHOTS+"/gear-outline.png"});
      await preview.locator(".node-exit").click();
      const jobs = await page.evaluate(()=>window.graphJobs);
      await page.evaluate(async()=>{ window.__pfRuntime.setParams({driveAngle:50}); await window.__pfRuntime.whenSettled(); });
      assert.equal(await page.evaluate(()=>window.graphJobs),jobs);
      await page.setViewportSize({width:390,height:810});
      await page.waitForSelector(".pf-graph.full");
      await show("Extrude","solid");
      await zoomToSelection();
      await pin.click();
      await panel.locator('.node[aria-label^="Gear outline"]').press("Enter");
      assert.ok(await unpin.isVisible());
      assert.equal(await preview.getAttribute("data-state"),"solid");
      await unpin.click();
      await page.locator('.pf-node-preview[data-state="profile"]').waitFor();
      await pin.click();
      const split = panel.locator(".inspector-grip");
      const beforeHeight = (await aside.boundingBox()).height;
      await split.press("ArrowUp");
      assert.ok((await aside.boundingBox()).height > beforeHeight);
      assert.ok(await page.locator(".pf-graph-docked").isVisible());
      assert.notEqual(await page.evaluate(()=>window.__pfRuntime.animation.state().status),"playing");
    }
    if (process.env.GRAPH_SCREENSHOTS) await page.screenshot({path:process.env.GRAPH_SCREENSHOTS+"/"+demo+".png"});
    await panel.getByRole("button", {name:"Code", exact:true}).click();
    const source = panel.locator(".part-source");
    assert.ok(await source.isVisible());
    assert.equal(await panel.locator(".node.pinned").count(), demo === "gearbox" ? 1 : 0);
    assert.equal(await preview.isHidden(),demo === "demo");
    assert.ok(await nodes.first().isHidden());
    await source.locator(".js-keyword").first().waitFor();
    const palette = () => source.evaluate(el => ["keyword","string","comment","literal","property","call"]
      .map(kind => getComputedStyle(el.querySelector(".js-" + kind)).color));
    const colors = await palette();
    assert.equal(new Set(colors).size,6);
    if (demo === "demo") {
      await page.click("#theme");
      assert.notDeepEqual(await palette(),colors);
      await page.click("#theme");
    }
    assert.equal(await source.textContent(), readFileSync(new URL("../src/parts/"+demo+".js", import.meta.url),"utf8"));
    assert.equal(await source.evaluate(el => el.isContentEditable),false);
    assert.ok(await panel.locator(".fit").isHidden());
    if (process.env.GRAPH_SCREENSHOTS) await page.screenshot({path:process.env.GRAPH_SCREENSHOTS+"/"+demo+"-code.png"});
    await panel.getByRole("button",{name:"Copy code"}).click();
    assert.equal(await page.evaluate(() => window.copied),await source.textContent());
    const active = source.locator(".source-link.source-current");
    const inView = () => active.evaluate(el => {
      const viewport = el.closest("pre").getBoundingClientRect();
      const rect = el.getBoundingClientRect();
      return rect.top >= viewport.top && rect.bottom <= viewport.bottom;
    });
    if (demo === "demo") {
      await source.locator(".linked-line").filter({hasText:"p.od"}).click();
      await field("Outer diameter").waitFor();
      await settled();
      await pin.click();
      await panel.getByRole("button", {name:"Code", exact:true}).click();
      assert.equal(await active.textContent(),"cylinder");
      assert.ok(await inView());
      await source.locator(".source-link").filter({hasText:/^cylinder$/}).last().press("Enter");
      await field("Bore").waitFor();
      assert.match(await preview.innerText(),/#1 · cylinder/);
      await panel.getByRole("button", {name:"Code", exact:true}).click();
      assert.match(await source.locator(".source-line.source-current").innerText(),/d.boreR/);
      await source.locator(".source-link").filter({hasText:/^cut$/}).click();
      assert.match(await aside.innerText(),/#6.*Cut/);
    } else {
      assert.equal(await active.textContent(), demo === "bracket" ? "cut" : "namedOutline");
      assert.ok(await inView());
      await source.locator(".source-link").filter({hasText:/^extrude$/}).click();
      assert.match(await aside.innerText(),/Extrude/);
      if (demo === "gearbox") assert.equal(await preview.getAttribute("data-state"),"profile");
    }
    await preview.locator(".node-exit").click();
    if (demo === "gearbox") {
      await panel.locator("header select").selectOption("plate");
      await panel.locator('.node[aria-label^="Union"]').waitFor();
      await panel.getByRole("button", {name:"Code", exact:true}).click();
      await source.locator(".source-link").filter({hasText:/^cylinder$/}).click();
      const choices = panel.locator(".source-choices button");
      assert.equal(await choices.count(),3);
      await choices.nth(1).click();
      assert.match(await aside.innerText(),/#4.*Cylinder/);
      await preview.locator(".node-exit").click();
    }
    await panel.getByRole("button", {name:"Code", exact:true}).click();
    await panel.getByRole("button", {name:"Graph", exact:true}).click();
    await nodes.first().waitFor();
    assert.ok(await source.isHidden());
    await panel.locator(".close").focus();
    await page.keyboard.press("Escape");
    await panel.waitFor({state:"hidden"});
    if (demo === "demo") {
      // Force a graph-only failure, then deliver a late reply across a reopen.
      await page.evaluate(() => { window.holdGraph = true; });
      await page.click('button[aria-label="Construction graph"]');
      await page.evaluate(() => {
        window.replyGraph({type:"error",message:"Graph test error"});
        window.holdGraph = false;
      });
      assert.equal(await panel.locator("[role=status]").innerText(),"Graph test error");
      assert.ok(await page.isEnabled("#download"));
      await page.keyboard.press("Escape");
      await page.click('button[aria-label="Construction graph"]');
      await nodes.first().waitFor();
      await page.evaluate(() => window.replyGraph({type:"error",message:"Stale error"}));
      assert.equal(await nodes.count(),7);
      await page.evaluate(() => window.__pfRuntime.dispose());
      assert.equal(await panel.count(),0);
    }
    console.log(demo,"passed");
  }
  // Exercise the connected graph without sending any requests to a provider.
  await page.addInitScript(() => {
    let labels = [];
    window.namingCalls = 0;
    window.testGraphRequest = async ({ action, nodes, key, name }) => {
      if (action === "load") return { labels };
      if (action === "rename") {
        const label = {key, name, manual:true};
        labels = labels.map(l => l.key === key ? label : l);
        return {labels:[label]};
      }
      if (action !== "name") throw new Error("Unexpected graph request");
      window.namingCalls++;
      labels = nodes.map(({ key, id }) => ({ key, name: "Operation " + id }));
      return { labels };
    };
  });
  await page.setViewportSize({width:1280,height:830});
  await page.goto(origin + "/demo.html");
  await page.waitForSelector("#download:enabled");
  const graph = page.locator(".pf-graph");
  for (const title of ["Operation 1", "Custom name"]) {
    await page.click('button[aria-label="Construction graph"]');
    const named = graph.locator(`.node[aria-label^="${title} "]`);
    await named.waitFor({timeout:5000});
    assert.equal(await page.evaluate(() => window.namingCalls),1);
    assert.equal(await graph.locator("header .node-actions").count(),0);
    await named.click();
    await graph.getByText("Edit name", {exact:true}).click();
    // The details toggle event populates the field asynchronously.
    await page.waitForFunction(value => document.querySelector('.pf-graph [aria-label="Node name"]')?.value === value, title, {timeout:3000});
    if (title === "Operation 1") {
      await graph.getByLabel("Node name").fill("Custom name");
      await graph.getByRole("button",{name:"Save",exact:true}).click();
      await graph.locator('.node[aria-label^="Custom name "]').waitFor({timeout:3000});
    }
    await graph.locator(".close").click();
  }
  assert.deepEqual(errors,[]);
} finally { await browser.close(); }
