// Self-hosted Geist + Geist Mono for the dev demos, so a standalone forge looks
// like the product. Dev-only: --pf-sans/--pf-mono fall back to system stacks for
// any consumer that doesn't load them (spec §2.2).
import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import part from "./parts/voronoi-panel.js";
import { mount } from "./framework/index.js";

// Dev-only app for the flat-patterns reference part (parts/voronoi-panel.js). `npm run
// dev`, then open /voronoi-panel.html. Not in vite.config.js's rollupOptions.input.
mount(part, {
  createWorker: (name) =>
    new Worker(new URL("./voronoi-panel-worker.js", import.meta.url), { type: "module", name }),
});
