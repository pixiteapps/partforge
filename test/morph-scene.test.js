// @vitest-environment happy-dom
// The morph scene's bookkeeping around WebGL. The renderer is a stand-in: what is
// drawn is checked in a real browser.
import { beforeEach, expect, test, vi } from "vitest";

const renderers = [];
vi.mock("three", async (importOriginal) => ({
  ...(await importOriginal()),
  WebGLRenderer: class {
    constructor() {
      this.domElement = document.createElement("canvas");
      this.renders = 0;
      renderers.push(this);
    }
    setPixelRatio() {}
    setSize() {}
    setViewport() {}
    clear() {}
    render() { this.renders++; }
    dispose() {}
    forceContextLoss() {}
  },
}));
const { createScene } = await import("../src/framework/morph/scene.js");

const BALL = { grow: 0, color: 0, opacity: 1, blend: 0, shape: null, time: 0, still: true };
beforeEach(() => { renderers.length = 0; });

test("a restored context is drawn again once, and not after dispose", () => {
  const scene = createScene({ clientWidth: 300, clientHeight: 200, append() {} });
  const [renderer] = renderers;
  const restore = () => renderer.domElement.dispatchEvent(new Event("webglcontextrestored"));
  restore(); // nothing drawn yet
  expect(renderer.renders).toBe(0);
  scene.draw(BALL);
  restore();
  expect(renderer.renders).toBe(2);
  scene.dispose();
  restore();
  expect(renderer.renders).toBe(2);
});
