// Self-hosted Geist + Geist Mono for the dev demos, so a standalone forge looks
// like the product. Dev-only: --pf-sans/--pf-mono fall back to system stacks for
// any consumer that doesn't load them (spec §2.2).
import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import part from "./parts/cable-arm.js";
import { mount } from "./framework/index.js";

// Dev/CI-only app for the cable arm (parts/cable-arm.js), the reference part for
// partforge/wiring: the cable is drawn as a tube that follows every joint. `npm run dev`,
// then open /cable-arm.html. Not in vite.config.js's rollupOptions.input. The handle is stashed
// on window for a smoke check, scripts/bench-pose.mjs (which counts the part's derives) or a
// console session to drive.
window.__pfPart = part;
window.__pfRuntime = mount(part, {
  createWorker: (name) =>
    new Worker(new URL("./cable-arm-worker.js", import.meta.url), { type: "module", name }),
});
