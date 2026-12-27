import "@fontsource-variable/geist";
import planter from "./parts/planter.js";
import { mount } from "./framework/index.js";
import { decodePreviewGlb } from "./framework/gltf/decode-preview.js";
import { cadAppearance } from "./framework/materials/resolve.js";
import { prepareShape } from "./framework/morph/prepare.js";
import { createScene } from "./framework/morph/scene.js";
import { mountMorph } from "./morph.js";

// Dev-only app for the morph player (partforge/morph), wired as a host would: a live
// viewer with a layer over it. The previews in test/fixtures/morph were made once, with
// encodePreviewGlb, from each part's default view at its defaults.
//
// window.__morph, for scripts/check-morph.mjs and the console:
//   player    the current player
//   runtime   the planter's viewer
//   names     every name onShape gave, nulls included
//   become()  what the Become button does; gives the player's answer
//   sheet(names?, steps?)   a canvas with a row for each shape and a column for each
//             [grow, color] step, in the page's theme. Names are file names without .glb.
const byId = (id) => document.getElementById(id);
const layer = byId("morph");
const caption = byId("caption");

const urls = {
  gearbox: new URL("../test/fixtures/morph/gearbox.glb", import.meta.url),
  "lattice-box": new URL("../test/fixtures/morph/lattice-box.glb", import.meta.url),
  propeller: new URL("../test/fixtures/morph/propeller.glb", import.meta.url),
  planter: new URL("../test/fixtures/morph/planter.glb", import.meta.url),
};
const files = new Map(Object.entries(urls).map(([name, url]) => [name, async () => (await fetch(url)).arrayBuffer()]));
let cycle = [...files.keys()]; // the dropped files alone, once there are any
let next = 0;

const detached = () => document.createElement("div");
const runtime = mount(planter, {
  createWorker: (name) =>
    new Worker(new URL("./planter-worker.js", import.meta.url), { type: "module", name }),
  elements: {
    viewer: byId("stage"), controls: detached(), tabs: detached(),
    status: { status: detached(), busy: detached(), phase: detached() },
    chrome: { theme: byId("theme") },
  },
});

let player = null; // null once it has ended
const names = [];

function start() {
  layer.className = "";
  const say = (name) => { caption.textContent = name ? `Example: ${name}` : "Forging…"; };
  say(null);
  player = mountMorph(layer, {
    createWorker: () => new Worker(new URL("./morph-demo-worker.js", import.meta.url), { type: "module" }),
    nextShape: async () => {
      const name = cycle[next++ % cycle.length];
      return { name, glb: await files.get(name)() };
    },
    onShape: (name) => { names.push(name); say(name); },
  });
  // The layer hides the viewer until the goo starts to fade off it.
  const canvas = layer.querySelector("canvas");
  new MutationObserver(() => {
    if (Number(canvas.style.opacity) < 1) layer.classList.add("clear");
  }).observe(canvas, { attributeFilter: ["style"] });
}
start();

async function end(ending) {
  const mine = player;
  if (!mine) return;
  layer.classList.add("ending"); // no caption: this one is the person's own
  const result = await ending(mine);
  if (player === mine) player = null;
  return result;
}

// Where the viewer's canvas is, in the layer.
function viewerRect() {
  const { left, top, width, height } = byId("stage").querySelector("canvas").getBoundingClientRect();
  const from = layer.getBoundingClientRect();
  return { left: left - from.left, top: top - from.top, width, height };
}

const become = () => end(async (mine) => {
  await runtime.ready;
  const target = runtime.getMorphTarget();
  return target ? mine.become({ ...target, rect: viewerRect() }) : mine.finish();
});

byId("settle").onclick = () => player?.settle();
byId("resume").onclick = () => { if (player) player.resume(); else start(); };
byId("become").onclick = become;
byId("finish").onclick = () => end((mine) => mine.finish());

addEventListener("dragover", (event) => event.preventDefault());
addEventListener("drop", (event) => {
  event.preventDefault();
  const dropped = [...event.dataTransfer.files].filter((file) => file.name.endsWith(".glb"));
  if (!dropped.length) return;
  cycle = dropped.map((file) => {
    const name = file.name.slice(0, -4);
    files.set(name, () => file.arrayBuffer());
    return name;
  });
  next = 0;
});

const STEPS = [[0.25, 0], [0.5, 0], [0.75, 0], [1, 0], [1, 0.2], [1, 0.5], [1, 1]];
const CELL = 320; // CSS px

async function sheet(rows = cycle, steps = STEPS) {
  const scale = Math.min(2, devicePixelRatio);
  const out = document.createElement("canvas");
  out.width = steps.length * CELL * scale;
  out.height = rows.length * CELL * scale;
  const context = out.getContext("2d");
  context.fillStyle = getComputedStyle(layer).backgroundColor;
  context.fillRect(0, 0, out.width, out.height);
  let canvas;
  const scene = createScene({ clientWidth: CELL, clientHeight: CELL, append: (made) => { canvas = made; } });
  try {
    for (const [row, name] of rows.entries()) {
      const { meshes } = await decodePreviewGlb(await files.get(name)());
      const shape = prepareShape(meshes.map((mesh) => ({ ...mesh, color: cadAppearance(mesh.display).color })));
      scene.setShape(shape);
      for (const [column, [grow, color]] of steps.entries()) {
        scene.draw({ grow, color, opacity: 1, blend: 0, time: 2, shape, still: false });
        context.drawImage(canvas, column * CELL * scale, row * CELL * scale);
      }
    }
  } finally {
    scene.dispose();
  }
  return out;
}

window.__morph = { get player() { return player; }, runtime, names, become, sheet };
