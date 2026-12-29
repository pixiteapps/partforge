// @vitest-environment happy-dom
// What mountMorph adds to a page, and that it takes all of it away again. Where a page
// has no WebGL this is three's own renderer; elsewhere it is a stand-in.
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const made = { renderers: [], observers: [], workers: 0 };
let webgl;
vi.mock("three", async (importOriginal) => {
  const three = await importOriginal();
  return {
    ...three,
    WebGLRenderer: class {
      constructor(options) {
        if (!webgl) return new three.WebGLRenderer(options);
        this.domElement = document.createElement("canvas");
        this.forceContextLoss = vi.fn();
        this.dispose = vi.fn();
        made.renderers.push(this);
      }
      setPixelRatio() {}
      setSize() {}
      setViewport() {}
      clear() {}
      compile() {}
      render() {}
    },
  };
});
const { mountMorph } = await import("../src/morph.js");

const host = () => {
  const element = document.createElement("div");
  document.body.append(element);
  return element;
};
const options = {
  createWorker: () => { made.workers++; return { postMessage() {}, terminate() {} }; },
  nextShape: async () => null,
};
let frames;

beforeEach(() => {
  webgl = true;
  Object.assign(made, { renderers: [], observers: [], workers: 0 });
  frames = new Set();
  let last = 0;
  vi.stubGlobal("requestAnimationFrame", () => { frames.add(++last); return last; });
  vi.stubGlobal("cancelAnimationFrame", (id) => frames.delete(id));
  vi.stubGlobal("ResizeObserver", class {
    constructor() { this.watching = []; made.observers.push(this); }
    observe(element) { this.watching.push(element); }
    disconnect() { this.watching = []; }
  });
});
afterEach(() => {
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test("without WebGL it throws, and leaves no canvas, worker, observer or frame", () => {
  webgl = false;
  vi.spyOn(console, "error").mockImplementation(() => {}); // three says so too
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  const element = host();
  expect(() => mountMorph(element, options)).toThrow(/WebGL/);
  expect(document.querySelectorAll("canvas")).toHaveLength(0);
  expect(element.childNodes).toHaveLength(0);
  expect(made.workers).toBe(0);
  expect(made.observers.flatMap((observer) => observer.watching)).toEqual([]);
  expect(frames.size).toBe(0);
});

test("dispose releases the WebGL context and stops watching the element's size", () => {
  const element = host();
  const player = mountMorph(element, options);
  const [renderer] = made.renderers;
  expect(element.querySelectorAll("canvas")).toHaveLength(1);
  expect(made.observers.map((observer) => observer.watching)).toEqual([[element]]);
  expect(frames.size).toBe(1);
  expect(renderer.forceContextLoss).not.toHaveBeenCalled();

  player.dispose();
  expect(renderer.dispose).toHaveBeenCalledTimes(1);
  expect(renderer.forceContextLoss).toHaveBeenCalledTimes(1);
  expect(made.observers.map((observer) => observer.watching)).toEqual([[]]);
  expect(element.childNodes).toHaveLength(0);
  expect(frames.size).toBe(0);
});
