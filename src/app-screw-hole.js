import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import part from "./parts/screw-hole.js";
import source from "./parts/screw-hole.js?raw";
import { mount } from "./framework/index.js";

window.__pfRuntime = mount(part, {
  constructionGraph: { source },
  createWorker: name => new Worker(new URL("./screw-hole-worker.js", import.meta.url), { type:"module", name }),
});
