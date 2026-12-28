// The person's own view of the morph player: drag to turn it, pinch or scroll to zoom,
// two fingers or the right button to move it, as in the main viewer. It is kept
// relative to the opening view, with that view's distance as 1, so it survives a
// change of area. The canvas must be in the document already.
import { PerspectiveCamera, Vector3 } from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { guardStaleTouches } from "../stale-touch-guard.js";
import { FOV_SLOPE, VIEW_DIRECTION } from "./camera.js";

const ZOOM = { nearest: 0.5, farthest: 2 }; // the nearest is still outside every shape
const FARTHEST_MOVE = 0.75; // of the way from the area's middle to its edge

const clamp = (value, limit) => Math.min(limit, Math.max(-limit, value));

// `onChange` is called when the person moves the view, and while it glides to a stop.
export function createLook(canvas, onChange) {
  const camera = new PerspectiveCamera();
  camera.position.copy(VIEW_DIRECTION).normalize();
  const root = canvas.getRootNode();
  const controls = new OrbitControls(camera, canvas);
  controls.minDistance = ZOOM.nearest;
  controls.maxDistance = ZOOM.farthest;
  const stopGuard = guardStaleTouches(canvas);
  let held = false;
  controls.addEventListener("start", () => { held = controls.enabled; }); // it comes even when disabled
  controls.addEventListener("end", () => { held = false; });
  controls.addEventListener("change", onChange);
  // The player's element may let presses through to what is below; its canvas takes them.
  canvas.style.pointerEvents = "auto";

  // How far the shape is moved in the picture: right and up, in the camera's frame.
  const move = { x: 0, y: 0 };
  const right = new Vector3(), up = new Vector3(), back = new Vector3();

  // The controls move the point they turn about. Here that is always the shape, so that
  // no turn or zoom gets the camera into it: what they moved goes to `move` instead.
  function takeMove() {
    camera.updateMatrixWorld(); // the controls move along its axes, and no renderer does this
    camera.matrixWorld.extractBasis(right, up, back);
    move.x -= controls.target.dot(right);
    move.y -= controls.target.dot(up);
    camera.position.sub(controls.target);
    controls.target.set(0, 0, 0);
  }

  return {
    // The view to draw now, for idlePose(). `canvasHeight` is there because a move
    // follows the finger at the size the shape is drawn in `area`.
    at(area, canvasHeight, still) {
      camera.fov = (2 * Math.atan((FOV_SLOPE * canvasHeight) / area.height) * 180) / Math.PI;
      controls.enableDamping = !still;
      // Under reduced motion each gesture has updated it already, and is what asked for this draw.
      if (!still) controls.update();
      takeMove();
      // The shape's middle stays in the area, however narrow that is and however near.
      const edge = FARTHEST_MOVE * FOV_SLOPE * camera.position.length();
      move.x = clamp(move.x, (edge * area.width) / area.height);
      move.y = clamp(move.y, edge);
      return { toCamera: camera.quaternion.clone().invert(), distance: camera.position.length(), move: { ...move } };
    },
    held: () => held,
    // No more gestures: presses go to what is below, and one under way stops counting.
    release() {
      controls.enabled = held = false;
      canvas.style.pointerEvents = "none";
    },
    dispose() {
      stopGuard();
      controls.dispose();
      // It looks for this one where the canvas is now, which a host may have removed.
      root.removeEventListener("keydown", controls._interceptControlDown, { capture: true });
    },
  };
}
