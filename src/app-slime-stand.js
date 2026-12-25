// Self-hosted Geist + Geist Mono for the dev demos, so a standalone forge looks
// like the product. Dev-only: --pf-sans/--pf-mono fall back to system stacks for
// any consumer that doesn't load them (spec §2.2).
import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import part from "./parts/slime-stand.js";
import { mount } from "./framework/index.js";

// Example app for the slime stand (parts/slime-stand.js), the goo helpers' reference
// part. `npm run dev`, then open /slime-stand.html. The handle is stashed on window so
// scripts/check-app.mjs can drive it; the part is exposed for its defaults, and every
// onParamsCommit is counted.
window.__pfPart = part;
window.__pfCommits = [];
window.__pfRuntime = mount(part, {
  createWorker: (name) =>
    new Worker(new URL("./slime-stand-worker.js", import.meta.url), { type: "module", name }),
  onParamsCommit: (commit) => { window.__pfCommits.push(commit); },
});
