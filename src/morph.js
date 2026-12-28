// partforge/morph: a ball of goo that grows into forges while someone waits, and at
// the end into their own model. A player on a canvas of its own: it never touches
// the main viewer. Main thread only. Shapes are prepared in a worker the host
// creates, a module that imports "partforge/morph/worker".
import { createController } from "./framework/morph/controller.js";
import { createScene } from "./framework/morph/scene.js";

export function mountMorph(element, { createWorker, nextShape, onShape, onFade }) {
  const scene = createScene(element, () => look());
  const { resize, look, dispose, ...player } = createController({ createWorker, nextShape, onShape, onFade }, {
    scene: { ...scene, dispose() { sizes.disconnect(); scene.dispose(); } },
    now: () => performance.now(),
    raf: (callback) => {
      const id = requestAnimationFrame(callback);
      return () => cancelAnimationFrame(id);
    },
    reducedMotion: matchMedia("(prefers-reduced-motion: reduce)"),
  });
  const sizes = new ResizeObserver(resize); // it also reports the first size
  sizes.observe(element);
  return { ...player, dispose };
}
