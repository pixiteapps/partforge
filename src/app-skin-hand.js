// Self-hosted Geist + Geist Mono for the dev demos, so a standalone forge looks
// like the product. Dev-only: --pf-sans/--pf-mono fall back to system stacks for
// any consumer that doesn't load them (spec §2.2).
import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import part from "./parts/skin-hand.js";
import { mount } from "./framework/index.js";

// Example app for the skin hand (parts/skin-hand.js), the reference part for strokes drawn on a
// k.subdiv body. `npm run dev`, then open /skin-hand.html. The runtime and the part are
// stashed on window, and every onParamsCommit is counted, so a script can drive a drag and
// check it commits once.
window.__pfPart = part;
window.__pfCommits = [];
window.__pfRuntime = mount(part, {
  createWorker: (name) =>
    new Worker(new URL("./skin-hand-worker.js", import.meta.url), { type: "module", name }),
  onParamsCommit: (commit) => { window.__pfCommits.push(commit); },
});
