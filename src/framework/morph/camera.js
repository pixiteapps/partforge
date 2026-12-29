// Where the morph player's shape stands before the camera. The camera is always at
// the origin looking down -Z, so a pose says it all:
//   position, rotation   the shape's frame in the camera's
//   projection           a Matrix4
//   lights               the directions the lights come from, in the camera's frame
//   rect                 the viewport, in CSS px of the player's element
// Lengths are the shape's own units, where its longest half-side is 1. No DOM.
import { MathUtils, Matrix4, Quaternion, Vector3 } from "three";
import { FAT, FILL, SECONDS } from "./constants.js";

// The CAD viewer's opening view: from this direction, with this field of view.
export const VIEW_DIRECTION = new Vector3(18, 12, 18);
export const FOV_SLOPE = Math.tan(MathUtils.degToRad(45 / 2));
const NEAR = 0.1;
const FAR = 100;
const RADIUS = Math.sqrt(3) + FAT; // of the sphere around a full ±1 cube and its goo, so every shape fits in it

const Z_AXIS = new Vector3(0, 0, 1);
// Models are Z-up; the world the camera and lights stand in is Y-up.
const UPRIGHT = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), -Math.PI / 2);
const TO_CAMERA = new Quaternion()
  .setFromRotationMatrix(new Matrix4().lookAt(VIEW_DIRECTION, new Vector3(), new Vector3(0, 1, 0))).invert();

// The opening view, before the person moves it: look.js gives the others.
const OPENING = { toCamera: TO_CAMERA, distance: 1, move: { x: 0, y: 0 } };

const mix = (from, to, t) => from + (to - from) * t;

// The idle camera. `angle` turns the shape about its own Z axis. `home` is how much
// of the way its `middle`, where the ball sits, is moved to the centre: 1 for the
// ball, 0 for the finished shape. `lights` are world directions. `look` is where it is
// seen from: `toCamera` turns the world into the camera's frame, `distance` is from the
// shape, and `move` is how far that is right and up of the camera's line of sight. In
// both, 1 is the distance that fits the shape in the area.
export function idlePose({ angle, middle, home, lights, look = OPENING }, rect) {
  const aspect = rect.width / rect.height;
  const slope = FILL * FOV_SLOPE * Math.min(1, aspect); // of the sphere's outline
  const distance = RADIUS / Math.sin(Math.atan(slope));
  const rotation = new Quaternion().setFromAxisAngle(Z_AXIS, angle).premultiply(UPRIGHT).premultiply(look.toCamera);
  const position = new Vector3(...middle).multiplyScalar(-home).applyQuaternion(rotation);
  position.addScaledVector(new Vector3(look.move.x, look.move.y, -look.distance), distance);
  const top = NEAR * FOV_SLOPE;
  return {
    position,
    rotation,
    projection: new Matrix4().makePerspective(-top * aspect, top * aspect, top, -top, NEAR, FAR),
    lights: lights.map((light) => light.clone().applyQuaternion(look.toCamera)),
    rect,
  };
}

// The live viewer's camera, from a MorphTarget. Its matrix takes the model's own
// coordinates, so a prepared shape's `center` and `scale` are undone first.
//
// The result is in the shape's units, not the model's: with everything shrunk
// towards the camera by one factor, and the projection to match, the picture is the
// same. Blending in the model's units instead would take the shape far away while it
// is still small, and it would dwindle on the way.
export function targetPose({ matrix, view, projection, rect }, { center, scale }, lights) {
  const toCamera = new Matrix4().fromArray(view);
  const model = toCamera.clone().multiply(new Matrix4().fromArray(matrix));
  const unit = Math.cbrt(Math.abs(model.determinant())) / scale; // one shape unit, in the camera's
  const position = new Vector3(...center).applyMatrix4(model).divideScalar(unit);
  const rotation = new Quaternion().setFromRotationMatrix(new Matrix4().extractRotation(model));
  const shrunk = new Matrix4().fromArray(projection);
  for (let row = 12; row < 16; row++) shrunk.elements[row] /= unit;
  return {
    position,
    rotation,
    projection: shrunk,
    lights: lights.map((light) => light.clone().transformDirection(toCamera)),
    rect,
  };
}

export function blendPoses(from, to, t) {
  const projection = new Matrix4();
  for (let i = 0; i < 16; i++) projection.elements[i] = mix(from.projection.elements[i], to.projection.elements[i], t);
  return {
    position: from.position.clone().lerp(to.position, t),
    rotation: from.rotation.clone().slerp(to.rotation, t),
    projection,
    lights: from.lights.map((light, i) => light.clone().lerp(to.lights[i], t).normalize()),
    rect: blendRects(from.rect, to.rect, t),
  };
}

export function blendRects(from, to, t) {
  return {
    left: mix(from.left, to.left, t),
    top: mix(from.top, to.top, t),
    width: mix(from.width, to.width, t),
    height: mix(from.height, to.height, t),
  };
}

// How many times as large a side of the area must be, about its middle, to reach both
// ends of the canvas's side.
export const reach = (start, size, canvas) => Math.max(1, (2 * Math.max(start + size / 2, canvas - start - size / 2)) / size);

export const modelMatrix = ({ position, rotation }) => new Matrix4().compose(position, rotation, new Vector3(1, 1, 1));

// The same picture in a viewport `x` times as wide and `y` times as high, about the same
// centre, so what reaches past the area is not cut off.
export function widen(pose, x, y) {
  const { left, top, width, height } = pose.rect;
  return {
    ...pose,
    projection: new Matrix4().makeScale(1 / x, 1 / y, 1).multiply(pose.projection),
    rect: { left: left - (width * (x - 1)) / 2, top: top - (height * (y - 1)) / 2, width: width * x, height: height * y },
  };
}

// The area on its way to where the host last put it. It starts fast and slows down,
// so that an area moved on every frame, each time a new start, is followed closely.
export function createGlide() {
  let from = null; // null once it is there
  let to = null;
  let start = 0;
  let drawn = null; // { rect, time } of the last at()

  return {
    // The first area is taken at once, and the same one again changes nothing.
    to({ left, top, width, height }) {
      if (to && to.left === left && to.top === top && to.width === width && to.height === height) return;
      to = { left, top, width, height };
      from = drawn && drawn.rect;
      start = drawn ? drawn.time : 0;
    },
    // The area to draw at `time`, in seconds; null before the first to().
    at(time, atOnce = false) {
      if (!to) return null;
      const left = 1 - (time - start) / SECONDS.glide; // of the way, 1 to 0
      if (atOnce || left < 1e-6) from = null;
      const rect = from ? blendRects(from, to, 1 - left ** 3) : to;
      drawn = { rect, time };
      return rect;
    },
  };
}
