// A BufferGeometry's bounding box and sphere, equal to three's bit for bit and several times
// faster: computeBoundingBox and computeBoundingSphere read each vertex through the
// attribute, which a drag that rewrites half a million vertices a move cannot afford.
// Math.min and Math.max, not comparisons, for three's signed zeros and NaN.
import { Box3, Sphere } from "three";

/** `geometry`'s position must be a plain three-a-vertex attribute, with no morph targets. */
export function updateBounds(geometry) {
  const P = geometry.attributes.position.array;
  let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
  for (let i = 0; i < P.length; i += 3) {
    const x = P[i], y = P[i + 1], z = P[i + 2];
    x0 = Math.min(x0, x); y0 = Math.min(y0, y); z0 = Math.min(z0, z);
    x1 = Math.max(x1, x); y1 = Math.max(y1, y); z1 = Math.max(z1, z);
  }
  const cx = (x0 + x1) * 0.5, cy = (y0 + y1) * 0.5, cz = (z0 + z1) * 0.5;
  let most = 0;
  for (let i = 0; i < P.length; i += 3) {
    const dx = cx - P[i], dy = cy - P[i + 1], dz = cz - P[i + 2];
    most = Math.max(most, dx * dx + dy * dy + dz * dz);
  }
  // No vertices, or one that is not finite: three's own answer, and its error message.
  if (P.length === 0 || !Number.isFinite(most)) {
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
    return;
  }
  geometry.boundingBox ??= new Box3();
  geometry.boundingBox.min.set(x0, y0, z0);
  geometry.boundingBox.max.set(x1, y1, z1);
  geometry.boundingSphere ??= new Sphere();
  geometry.boundingSphere.center.set(cx, cy, cz);
  geometry.boundingSphere.radius = Math.sqrt(most);
}
