// partforge/morph — a ball of goo that grows into forges while someone waits, and at
// the end into their own model. Main thread; it draws on a canvas of its own and
// never touches a mounted viewer.

/** A rectangle in CSS px, from the top left of the element given to `mountMorph`. */
export interface MorphRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** One forge to grow into. */
export interface MorphShape {
  /** Its title, handed back through `onShape`. */
  name: string;
  /** Its cached preview, a GLB written by `partforge/gltf`. Over 1,000,000 bytes or 200,000 triangles it is skipped, as it is when its long thin triangles would have to be split into over 350,000. */
  glb: ArrayBuffer | Uint8Array;
}

export interface MorphMesh {
  positions: Float32Array;
  normals: Float32Array | null;
  indices: Uint32Array | null;
  /** 0xRRGGBB. */
  color: number;
  /** 0 to 1, as in three's MeshStandardMaterial. Without them it has the plain CAD finish. */
  metalness?: number;
  roughness?: number;
}

/** The live viewer's model and camera, for the goo to grow into. Matrices are column-major. */
export interface MorphTarget {
  meshes: MorphMesh[];
  /** The live viewer's light when it is not the shared CAD style's: hemisphere, key and fill intensities, and the hemisphere's ground colour. */
  lights?: { intensities: [number, number, number]; ground: number };
  /** Model to world: rigid, or with one scale for all axes. */
  matrix: number[];
  /** World to camera. */
  view: number[];
  projection: number[];
  /** The viewer's canvas. */
  rect: MorphRect;
}

export interface MorphOptions {
  /** Starts a module worker that imports `"partforge/morph/worker"`. */
  createWorker: () => Worker;
  /** Asked for one shape at a time; `null` when there are no more. One that fails is skipped. */
  nextShape: () => Promise<MorphShape | null>;
  /** The shape's name from when its color comes in until it melts, else null. */
  onShape?: (name: string | null) => void;
  /**
   * Called once, as the canvas starts to fade out at the end of `become()` or in
   * `finish()`: a background of the host's own can go now. `dispose()` does not call it.
   */
  onFade?: () => void;
}

export interface MorphPlayer {
  /** false stops all work and keeps the pose, a running `become()` or `finish()` included; true goes on from there. */
  setActive(on: boolean): void;
  /** The part of the element to be centred in; the whole element until this is called. */
  setArea(rect: MorphRect): void;
  /** Melts to the ball within 0.4 s and starts no more shapes. */
  settle(): void;
  /** Starts the shapes again after `settle()`. */
  resume(): void;
  /**
   * Grows into the person's own model, going from the person's view of the goo to the
   * target's camera, then disposes. `"faded"` when it was a plain
   * fade instead: a model too large or too slow to prepare, a slow device, reduced
   * motion, or `finish()` or `dispose()` meanwhile. Throws for a malformed target, and
   * the player goes on as if it had not been called. A hidden tab gets no frames, so
   * there it stays pending: set a time limit of your own, then `dispose()`.
   */
  become(target: MorphTarget): Promise<"became" | "faded">;
  /** Fades out over 0.3 s, then disposes. Stays pending in a hidden tab, like `become()`. */
  finish(): Promise<void>;
  /** Removes everything at once. Pending promises resolve. */
  dispose(): void;
}

/**
 * Starts the player in `element`, which must be positioned (its canvas is absolute
 * and covers it). The person can turn, move and zoom the shapes: the canvas takes
 * presses, whatever the element's own `pointer-events`, until an ending begins.
 * Throws, leaving nothing behind, if WebGL is unavailable. Under
 * `prefers-reduced-motion` it draws a still ball and loads no shapes.
 */
export function mountMorph(element: HTMLElement, options: MorphOptions): MorphPlayer;
