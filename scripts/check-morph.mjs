// Browser check for the morph player (partforge/morph) on its demo page, morph.html:
//
//   1. One full cycle plays: a forge is named, the ball comes back, the next forge.
//   2. A drag, a right drag and the wheel turn, move and zoom the goo, and not the viewer.
//   3. From that view, become() ends as "became", and its last goo frame has the live viewer's
//      silhouette: the two bounding boxes agree within 1 px on every side. The
//      viewer's edge lines are left out, since the goo has none.
//   4. That ending, and dispose() on a second player in the middle of a cycle, leave
//      the viewer's canvas alone on the page and no morph worker.
//   5. Nothing logs an error.
//
// The page's clock runs at a quarter of its speed, for two reasons: software GL draws
// few frames, and a machine too slow for the player's time limits would get the ball alone.
//
//   node scripts/check-morph.mjs [--keep]
//
// Set CHECK_PORT to run on a port other than 5193. Requires Playwright + Chromium:
// `npm i -D playwright && npx playwright install chromium`.
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const PORT = Number(process.env.CHECK_PORT) || 5193;
const keepServer = process.argv.includes("--keep");
const root = fileURLToPath(new URL("..", import.meta.url));
const viteBin = join(root, "node_modules/vite/bin/vite.js");
const ENTRY = "morph.html";
const SLOWER = 4;
const TOLERANCE = 1; // px
const TIMEOUT = 120_000;
const ENDING_TIMEOUT = 60_000; // become() takes about nine seconds on the slow clock, and longer where frames are slow

let vite;
let viteState = null;
let viteFailure = null;
let viteLogDir;
let viteStderrPath;

function startVite() {
  viteLogDir = mkdtempSync(join(tmpdir(), "partforge-check-morph-"));
  const stdoutFd = openSync(join(viteLogDir, "vite.stdout.log"), "w");
  viteStderrPath = join(viteLogDir, "vite.stderr.log");
  const stderrFd = openSync(viteStderrPath, "w");
  try {
    vite = spawn(process.execPath, [viteBin, "--port", String(PORT), "--strictPort"], {
      cwd: root, detached: true, stdio: ["ignore", stdoutFd, stderrFd],
    });
  } finally {
    closeSync(stdoutFd);
    closeSync(stderrFd);
  }
  vite.on("error", (error) => { viteFailure = error; });
  vite.on("exit", (code, signal) => { viteState = { code, signal }; });
  vite.unref();
}

function viteStderr() {
  if (!viteStderrPath || !existsSync(viteStderrPath)) return "";
  return readFileSync(viteStderrPath, "utf8").slice(-4000).trim().replace(/\s+/g, " ");
}

async function waitForVite(url) {
  for (let i = 0; i < 80; i++) {
    if (viteFailure) throw viteFailure;
    if (viteState) throw new Error(`dev server stopped before startup: ${viteStderr()}`);
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(250) });
      if (response.ok) { await sleep(250); if (!viteState) return; }
    } catch { /* still starting */ }
    await sleep(250);
  }
  throw new Error(`dev server did not start: ${viteStderr()}`);
}

async function stopVite() {
  if (!vite?.pid) return;
  const alive = () => { try { process.kill(-vite.pid, 0); return true; } catch { return false; } };
  if (!alive()) return;
  process.kill(-vite.pid, "SIGTERM");
  for (let i = 0; i < 40 && alive(); i++) await sleep(50);
  if (alive()) process.kill(-vite.pid, "SIGKILL");
}

// Runs in the page before the app: the slow clock, the viewer without edge lines, and
// the box around what a canvas shows, read against its top left pixel.
function instrument(slower) {
  const now = performance.now.bind(performance);
  performance.now = () => now() / slower;

  const PageWorker = window.Worker;
  window.Worker = class extends PageWorker {
    constructor(...args) {
      super(...args);
      // First to hear each message, so the app gets the meshes with their lines gone.
      this.addEventListener("message", ({ data }) => {
        for (const mesh of data?.meshes ?? []) if (mesh.edges) mesh.edges = new Float32Array(0);
      });
    }
  };

  window.__silhouette = (source) => {
    const canvas = document.createElement("canvas");
    const { width, height } = Object.assign(canvas, { width: source.width, height: source.height });
    const context = canvas.getContext("2d", { willReadFrequently: true });
    context.drawImage(source, 0, 0);
    const { data } = context.getImageData(0, 0, width, height);
    const box = { left: width, top: height, right: -1, bottom: -1 };
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const o = 4 * (y * width + x);
      let off = 0;
      for (let channel = 0; channel < 4; channel++) off = Math.max(off, Math.abs(data[o + channel] - data[channel]));
      if (off < 24) continue;
      box.left = Math.min(box.left, x);
      box.right = Math.max(box.right, x);
      box.top = Math.min(box.top, y);
      box.bottom = Math.max(box.bottom, y);
    }
    return { width, height, ...box };
  };
}

const morphWorkers = (page) => page.workers().filter((worker) => worker.url().includes("morph-demo-worker"));

// The viewer's canvas is the only one of three's left, and no morph worker runs.
async function checkGone(page, after) {
  const canvases = await page.evaluate(() => [...document.querySelectorAll("canvas[data-engine]")].map((canvas) => canvas.closest("#stage, #morph")?.id));
  if (canvases.join() !== "stage") throw new Error(`${after} left canvases in: ${canvases.join(", ") || "nothing"}`);
  for (let i = 0; i < 40 && morphWorkers(page).length; i++) await sleep(50);
  if (morphWorkers(page).length) throw new Error(`${after} left a morph worker running`);
}

async function run(page) {
  await page.goto(`http://localhost:${PORT}/${ENTRY}`, { waitUntil: "load", timeout: 30_000 });

  // 1. A full cycle.
  await page.waitForFunction(() => window.__morph?.names.length >= 3, null, { timeout: TIMEOUT });
  const names = await page.evaluate(() => window.__morph.names);
  if (!(names[0] && names[1] === null && names[2] && names[2] !== names[0])) throw new Error(`the cycle named ${JSON.stringify(names)}`);
  console.log(`  cycle: ${names[0]}, the ball, ${names[2]}`);

  // 2. The person turns, moves and zooms the view, seen on the ball alone. The viewer
  // below stays as it was.
  await page.click("#settle");
  await sleep(400 * SLOWER + 500);
  const ball = async () => {
    const { left, right, top, bottom } = await page.evaluate(() => new Promise((resolve) => {
      // Right after the player has drawn: later the canvas reads back empty.
      requestAnimationFrame(() => resolve(window.__silhouette(document.querySelector("#morph canvas"))));
    }));
    return { x: (left + right) / 2, y: (top + bottom) / 2, size: right - left };
  };
  const viewerCamera = () => page.evaluate(() => JSON.stringify(window.__morph.runtime.getViewerState().camera));
  const [camera, start] = [await viewerCamera(), await ball()];
  // The view glides to a stop a share per frame, so a slow machine takes longer over it.
  const glided = () => page.evaluate(() => new Promise((resolve) => {
    let left = 60;
    const next = () => (left-- ? requestAnimationFrame(next) : resolve());
    next();
  }));
  const drag = async (button, dx, dy) => {
    await page.mouse.move(640, 380);
    await page.mouse.down({ button });
    await page.mouse.move(640 + dx, 380 + dy, { steps: 5 });
    await page.mouse.up({ button });
    await glided();
  };
  await drag("left", 220, 90);
  await drag("right", 120, -60);
  const moved = await ball();
  if (Math.abs(moved.x - start.x - 120) > 25 || Math.abs(moved.y - start.y + 60) > 25) throw new Error(`the ball did not follow the pointer: ${JSON.stringify({ start, moved })}`);
  await page.mouse.wheel(0, -400);
  await glided();
  const zoomed = await ball();
  if (!(zoomed.size > moved.size * 1.1)) throw new Error(`the ball did not grow: ${JSON.stringify({ moved, zoomed })}`);
  if (await viewerCamera() !== camera) throw new Error("the viewer below moved with the goo's view");
  console.log("  view: turned, moved and zoomed");

  // 3. The ending, from that view. The canvas starts to fade right after its last full frame is drawn.
  const { result, goo, live } = await page.evaluate(async (limit) => {
    const canvas = document.querySelector("#morph canvas");
    const last = new Promise((resolve) => {
      new MutationObserver(() => {
        if (canvas.style.opacity !== "" && Number(canvas.style.opacity) < 1) resolve(window.__silhouette(canvas));
      }).observe(canvas, { attributeFilter: ["style"] });
    });
    const { become, runtime } = window.__morph;
    const stalled = new Promise((_, reject) => {
      setTimeout(() => reject(new Error(`become() did not finish within ${limit / 1000} s`)), limit);
    });
    const [result, goo] = await Promise.race([Promise.all([become(), last]), stalled]);
    return { result, goo, live: window.__silhouette(runtime.renderCurrent({ width: goo.width, height: goo.height, hideGrid: true })) };
  }, ENDING_TIMEOUT);
  console.log(`  goo:  ${JSON.stringify(goo)}\n  live: ${JSON.stringify(live)}`);
  if (result !== "became") throw new Error(`become() ended as "${result}"`);
  if (goo.right <= goo.left || live.right <= live.left) throw new Error("a silhouette is empty");
  for (const side of ["left", "top", "right", "bottom"]) {
    if (Math.abs(goo[side] - live[side]) > TOLERANCE) throw new Error(`the silhouettes are ${Math.abs(goo[side] - live[side])} px apart at the ${side}`);
  }

  // 4. What is left behind.
  await checkGone(page, "become()");
  await page.click("#resume");
  for (let i = 0; i < 400 && !morphWorkers(page).length; i++) await sleep(50);
  if (!morphWorkers(page).length) throw new Error("the second player started no worker");
  await page.evaluate(() => window.__morph.player.dispose());
  await checkGone(page, "dispose()");
}

let failed = false;
let browser;
try {
  startVite();
  await waitForVite(`http://localhost:${PORT}/${ENTRY}`);
  browser = await chromium.launch();
  const errors = [];
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.addInitScript(instrument, SLOWER);
  page.on("console", (m) => { if (m.type() === "error") errors.push("console: " + m.text()); });
  page.on("pageerror", (e) => errors.push("pageerror: " + (e?.message ?? e)));
  page.on("worker", (w) => w.on("console", (m) => { if (m.type() === "error") errors.push("worker: " + m.text()); }));
  console.log(`check-morph http://localhost:${PORT}/${ENTRY}`);
  try {
    await run(page);
  } catch (error) {
    errors.push(`check: ${error?.message ?? error}`);
  }
  await page.close();
  console.log(`  errors: ${errors.length}`);
  for (const e of errors.slice(0, 12)) console.log("    - " + String(e).split("\n")[0]);
  if (errors.length) failed = true;
} catch (error) {
  console.log(`check-morph: ${error?.message ?? error}`);
  failed = true;
} finally {
  try { await browser?.close(); } catch { /* best effort */ }
  if (!keepServer) await stopVite();
  else if (vite?.pid) console.log(`  vite: kept running (pid ${vite.pid})`);
  if (viteLogDir) rmSync(viteLogDir, { recursive: true, force: true });
}
console.log(failed ? "check-morph: FAIL" : "check-morph: PASS");
process.exit(failed ? 1 : 0);
