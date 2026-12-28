// The person's own view of the morph player: drag to turn it, pinch or scroll to zoom,
// two fingers or the right button to move it, as in the main viewer. It is kept
// relative to the opening view, with that view's distance as 1, so it survives a
// change of area. The canvas must be in the document already.
import { PerspectiveCamera } from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { FOV_SLOPE, VIEW_DIRECTION } from "./camera.js";

const ZOOM = { nearest: 0.5, farthest: 2 }; // the nearest is still outside every shape
const FARTHEST_MOVE = 0.4; // the picture's edge is at 0.41, so the shape cannot be lost

// `onChange` is called when the person moves the view, and while it glides to a stop.
export function createLook(canvas, onChange) {
  const camera = new PerspectiveCamera();
  camera.position.copy(VIEW_DIRECTION).normalize();
  const controls = new OrbitControls(camera, canvas);
  controls.minDistance = ZOOM.nearest;
  controls.maxDistance = ZOOM.farthest;
  controls.maxTargetRadius = FARTHEST_MOVE;
  let held = false;
  controls.addEventListener("start", () => { held = true; });
  controls.addEventListener("end", () => { held = false; });
  controls.addEventListener("change", onChange);
  // The player's element may let presses through to what is below; its canvas takes them.
  canvas.style.pointerEvents = "auto";

  return {
    // The view to draw now, for idlePose(). `share` is the area's part of the canvas's
    // height: a move follows the finger at the size the shape is drawn.
    at(share, still) {
      camera.fov = (2 * Math.atan(FOV_SLOPE / share) * 180) / Math.PI;
      controls.enableDamping = !still;
      // Under reduced motion each gesture has updated it already, and is what asked for this draw.
      if (!still) controls.update();
      camera.updateMatrixWorld(); // the controls move it along these axes, and no renderer does this
      return { toCamera: camera.quaternion.clone().invert(), from: camera.position };
    },
    held: () => held,
    // No more gestures: presses go to what is below, and one under way stops counting.
    release() {
      controls.enabled = held = false;
      canvas.style.pointerEvents = "none";
    },
    dispose: () => controls.dispose(),
  };
}
