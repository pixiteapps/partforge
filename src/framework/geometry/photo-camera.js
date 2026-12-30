// A photo's camera as plain numbers a part can hold:
//
//   { from: [x, y, z], at: [x, y, z], up: [x, y, z], fov, aspect }
//
// in the part's own frame, millimetres. `fov` is the vertical angle of view in degrees and
// `aspect` the photo's width over its height. The optical centre is the middle of the photo.
// A spot on the photo is [u, v], fractions from the top left.
//
// Import-free: a part's build, lint and the oracle all read it.

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const minus = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const unit = (v) => { const l = Math.hypot(...v); return v.map((c) => c / l); };

/** Whether `v` is an array of exactly `n` finite numbers. */
export const isNumbers = (v, n) => Array.isArray(v) && v.length === n && Array.from(v).every(Number.isFinite);

const LEAST_TILT = 1e-6; // sine of the angle between `up` and the viewing direction

/** What is wrong with a camera, in words, or null when nothing is. */
export function validCamera(camera) {
  if (camera === null || typeof camera !== "object" || Array.isArray(camera)) return "the camera must be an object { from, at, up, fov, aspect }";
  for (const key of ["from", "at", "up"]) {
    if (!isNumbers(camera[key], 3)) return `the camera's ${key} must be three finite numbers`;
  }
  const { from, at, up, fov, aspect } = camera;
  const view = minus(at, from);
  if (!(Math.hypot(...view) > 0)) return "the camera's from and at must be different points";
  if (!(Math.hypot(...up) > 0)) return "the camera's up must not be zero";
  if (!(Math.hypot(...cross(unit(view), unit(up))) > LEAST_TILT)) return "the camera's up must not point along its viewing direction";
  if (!(Number.isFinite(fov) && fov > 0 && fov < 180)) return "the camera's fov must be more than 0 and less than 180 degrees";
  if (!(Number.isFinite(aspect) && aspect > 0)) return "the camera's aspect must be more than 0 (the photo's width / height)";
  return null;
}

/** The camera's axes, X right, Y down, Z away from it, and half the photo's size one unit away. */
function frameOf({ from, at, up, fov, aspect }) {
  const z = unit(minus(at, from));
  const x = unit(cross(z, unit(up)));
  const halfHeight = Math.tan((fov * Math.PI) / 360);
  return { x, y: cross(z, x), z, halfHeight, halfWidth: halfHeight * aspect };
}

/**
 * Where a point of the part lands on the photo, [u, v]; null when it is not in front of the
 * camera. The camera must be one `validCamera` accepts: it is not checked here.
 */
export function projectPoint(camera, point) {
  const { x, y, z, halfWidth, halfHeight } = frameOf(camera);
  const p = minus(point, camera.from);
  const depth = dot(p, z);
  if (!(depth > 0)) return null;
  return [0.5 + dot(p, x) / depth / halfWidth / 2, 0.5 + dot(p, y) / depth / halfHeight / 2];
}

/** The ray from the camera through a spot [u, v] on the photo. `dir` has length 1. */
export function photoRay(camera, spot) {
  const problem = validCamera(camera);
  if (problem) throw new Error(`photoRay: ${problem}`);
  if (!isNumbers(spot, 2)) throw new Error("photoRay: the spot must be two finite numbers [u, v], fractions of the photo from its top left");
  const { x, y, z, halfWidth, halfHeight } = frameOf(camera);
  const a = (2 * spot[0] - 1) * halfWidth, b = (2 * spot[1] - 1) * halfHeight;
  return { origin: [...camera.from], dir: unit(z.map((c, k) => c + a * x[k] + b * y[k])) };
}
