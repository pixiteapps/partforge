// Reuse the smoke runner’s server and browser, or run standalone against npm run dev.
import assert from "node:assert/strict";
import { chromium } from "playwright";

export async function checkScrewHole(browser, url) {
  const page = await browser.newPage({viewport:{width:1440,height:960}});
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  page.setDefaultTimeout(8000);
  await page.goto(url);
  await page.waitForSelector("#download:enabled");
  const button = name => page.getByRole("button",{name,exact:true});
  await button("Construction graph").click();
  const panel = page.locator(".pf-graph");
  const aside = panel.locator("aside");
  const node = title => panel.locator(`.node[aria-label^="${title}"]`);
  await node("M3 Countersunk Hole").click();
  const toggle = button("Show screw");
  await toggle.waitFor();
  assert.equal(await toggle.getAttribute("aria-pressed"),"false");
  await toggle.click();
  assert.equal(await toggle.getAttribute("aria-pressed"),"true");
  await button("Pin preview").click();
  const change = async label => {
    const select = aside.locator("select").filter({has:page.locator("option",{hasText:label})});
    await select.selectOption({label});
    await page.evaluate(()=>window.__pfRuntime.whenSettled());
  };
  await change("M4");
  await node("M4 Countersunk Hole").waitFor();
  await change("Counterbore");
  await node("M4 Counterbored Hole").waitFor();
  await toggle.waitFor();
  assert.equal(await toggle.getAttribute("aria-pressed"),"true");
  assert.equal(await node("M4 Counterbored Hole").getAttribute("aria-pressed"),"true");
  assert.ok(await button("Unpin").isVisible());
  assert.match(await aside.locator(".node-values").innerText(),/4\.5 mm/);
  await button("Code").click();
  const link = panel.locator(".source-link.source-current");
  assert.equal(await link.textContent(),"screwHole");
  await link.click();
  await button("Unpin").click();
  await panel.locator("header select").selectOption("base");
  await node("M4 Pilot Hole").click();
  assert.match(await aside.locator(".node-values").innerText(),/3\.5 mm/);
  assert.deepEqual(errors,[]);
  console.log("Screw hole controls, preview, selection, pin and source navigation passed");
  await page.close();
}

if (import.meta.main) {
  const browser = await chromium.launch();
  try {
    await checkScrewHole(browser, (process.argv[2] ?? "http://127.0.0.1:5173") + "/screw-hole.html");
  } finally { await browser.close(); }
}
