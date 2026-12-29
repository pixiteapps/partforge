// The Web Worker that prepares forges off the main thread. It takes { id, meshes }
// and answers { id, shape }, with the shape's buffers transferred, or
// { id, error }. A forge that fails does not stop the next one.
import { prepareShape } from "./prepare.js";

const buffersOf = ({ meshes, grid, sealed, blurred, way, bend }) => [
  grid, sealed, blurred, way, ...bend,
  ...meshes.flatMap((mesh) => [mesh.positions, mesh.normals, mesh.gooPositions, mesh.gooNormals]),
].map((array) => array.buffer);

self.onmessage = ({ data: { id, meshes } }) => {
  try {
    const shape = prepareShape(meshes);
    self.postMessage({ id, shape }, buffersOf(shape));
  } catch (error) {
    self.postMessage({ id, error: String(error?.message ?? error) });
  }
};
